import { joinRoom } from 'trystero';

const APP_ID = 'satisretro-webrtc-v1';

// Verified Nostr relays that accept ephemeral WebRTC signaling events
const RELAY_URLS = [
  'wss://nostr.azzamo.net',
  'wss://fanfares.nostr1.com',
  'wss://bucket.coracle.social',
  'wss://nostr-01.yakihonne.com',
  'wss://relay.nostr.net',
  'wss://nostrelay.circum.space',
];

// Cloudflare Worker proxy that returns short-lived expiring Metered TURN credentials
const TURN_WORKER_URL = 'https://zeroretro-turn.alecaputo97.workers.dev';

let cachedTurn = null; // { iceServers, expiresAt }

async function fetchTurnServers() {
  if (cachedTurn && Date.now() < cachedTurn.expiresAt - 60_000) {
    return cachedTurn.iceServers;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(TURN_WORKER_URL, { signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
      cachedTurn = {
        iceServers: data.iceServers,
        expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 3600_000,
      };
      return cachedTurn.iceServers;
    }
    return [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

export function createRoomSync(
  roomId,
  { getState, getSelfProfile, onRemoteState, onPeersChange, onStatusChange }
) {
  const tabId = Math.random().toString(36).slice(2, 10);
  const webrtcPeers = new Map(); // peerId -> { clientId, name }
  const tabPeers = new Map(); // tabId -> { clientId, name }
  let room = null;
  let syncAction = null;
  let presenceAction = null;
  let broadcastChannel = null;
  let closed = false;

  const notifyPeers = () => {
    const list = [];
    const seenClientIds = new Set();

    for (const info of webrtcPeers.values()) {
      list.push(info);
      if (info.clientId) seenClientIds.add(info.clientId);
    }
    for (const info of tabPeers.values()) {
      // Avoid duplicating a peer already connected via WebRTC
      if (!info.clientId || !seenClientIds.has(info.clientId)) {
        list.push(info);
      }
    }
    onPeersChange(list);
  };

  const handleBeforeUnload = () => {
    if (broadcastChannel) {
      try {
        broadcastChannel.postMessage({ type: 'bye', tabId });
      } catch {
        // ignore
      }
    }
  };

  // Same-browser tab sync via BroadcastChannel
  if (typeof BroadcastChannel !== 'undefined') {
    broadcastChannel = new BroadcastChannel(`satisretro:${roomId}`);
    broadcastChannel.onmessage = (event) => {
      if (closed || !event.data || event.data.tabId === tabId) return;
      const { type, payload, profile, tabId: senderTabId } = event.data;
      if (type === 'state' && payload) {
        onRemoteState(payload);
      } else if (type === 'hello') {
        if (profile) {
          tabPeers.set(senderTabId, {
            clientId: profile.clientId || null,
            name: profile.name || 'Joining...',
            ready: Boolean(profile.ready),
          });
          notifyPeers();
        }
        broadcastChannel.postMessage({
          type: 'welcome',
          tabId,
          payload: getState(),
          profile: getSelfProfile(),
        });
      } else if (type === 'welcome') {
        if (payload) onRemoteState(payload);
        if (profile) {
          tabPeers.set(senderTabId, {
            clientId: profile.clientId || null,
            name: profile.name || 'Joining...',
            ready: Boolean(profile.ready),
          });
          notifyPeers();
        }
      } else if (type === 'profile' && profile) {
        tabPeers.set(senderTabId, {
          clientId: profile.clientId || null,
          name: profile.name || 'Joining...',
          ready: Boolean(profile.ready),
        });
        notifyPeers();
      } else if (type === 'bye') {
        if (tabPeers.delete(senderTabId)) {
          notifyPeers();
        }
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    broadcastChannel.postMessage({ type: 'hello', tabId, profile: getSelfProfile() });
  }

  // Cross-device P2P WebRTC sync via Trystero (Nostr relays + expiring TURN from Cloudflare Worker)
  const initWebRTC = async () => {
    try {
      onStatusChange('connecting');
      const turnConfig = await fetchTurnServers();
      if (closed) return;

      const roomConfig = {
        appId: APP_ID,
        relayConfig: { urls: RELAY_URLS },
      };
      if (turnConfig.length > 0) {
        roomConfig.turnConfig = turnConfig;
      }

      room = joinRoom(roomConfig, roomId);
      syncAction = room.makeAction('board-sync');
      presenceAction = room.makeAction('presence');

      room.ready
        .then(() => {
          if (!closed) onStatusChange('ready');
        })
        .catch(() => {
          if (!closed) onStatusChange('offline');
        });

      syncAction.onMessage((remoteState) => {
        if (closed || !remoteState) return;
        onRemoteState(remoteState);
      });

      presenceAction.onMessage((profile, { peerId }) => {
        if (closed || !profile) return;
        webrtcPeers.set(peerId, {
          clientId: profile.clientId || null,
          name: (profile.name || '').trim() || 'Joining...',
          ready: Boolean(profile.ready),
        });
        notifyPeers();
      });

      room.onPeerJoin(({ peerId }) => {
        if (closed) return;
        if (!webrtcPeers.has(peerId)) {
          webrtcPeers.set(peerId, { clientId: null, name: 'Joining...', ready: false });
        }
        notifyPeers();
        // Share our full state and profile with the newly joined peer
        syncAction.send(getState(), { target: peerId }).catch(() => {});
        presenceAction.send(getSelfProfile(), { target: peerId }).catch(() => {});
      });

      room.onPeerLeave(({ peerId }) => {
        if (closed) return;
        webrtcPeers.delete(peerId);
        notifyPeers();
      });

      room.onError((err) => {
        if (closed) return;
        console.warn('[ZeroRetro WebRTC]', err);
        if (err?.code === 'relay-failed') {
          onStatusChange('offline');
        }
      });
    } catch {
      if (!closed) onStatusChange('offline');
    }
  };

  initWebRTC();

  function broadcastState(state) {
    if (closed) return;
    if (broadcastChannel) {
      try {
        broadcastChannel.postMessage({ type: 'state', tabId, payload: state });
      } catch {
        // ignore
      }
    }
    if (syncAction && webrtcPeers.size > 0) {
      syncAction.send(state).catch(() => {});
    }
  }

  function broadcastProfile(profile) {
    if (closed) return;
    if (broadcastChannel) {
      try {
        broadcastChannel.postMessage({ type: 'profile', tabId, profile });
      } catch {
        // ignore
      }
    }
    if (presenceAction && webrtcPeers.size > 0) {
      presenceAction.send(profile).catch(() => {});
    }
  }

  async function destroy() {
    closed = true;
    window.removeEventListener('beforeunload', handleBeforeUnload);
    handleBeforeUnload();
    webrtcPeers.clear();
    tabPeers.clear();
    if (broadcastChannel) {
      broadcastChannel.close();
      broadcastChannel = null;
    }
    if (room) {
      try {
        await room.leave();
      } catch {
        // ignore
      }
      room = null;
    }
  }

  return {
    broadcastState,
    broadcastProfile,
    destroy,
  };
}

'use strict';

const DOMAIN = 'meet.jit.si';
const ROOM_PATTERN = /^Unorthodox-[a-f0-9]{32}$/;

function parseRoom(value) {
  const input = value.trim();
  if (ROOM_PATTERN.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.hostname !== DOMAIN || url.port || url.username || url.password) return null;
    const room = url.pathname.slice(1);
    return ROOM_PATTERN.test(room) ? room : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

function createRoom(crypto) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return 'Unorthodox-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function inviteLink(room) {
  return `https://${DOMAIN}/${room}`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseRoom, createRoom, inviteLink };
}

if (typeof document !== 'undefined') {
  const setup = document.querySelector('#setup');
  const meeting = document.querySelector('#meeting');
  const form = document.querySelector('#join-form');
  const roomInput = document.querySelector('#room');
  const nameInput = document.querySelector('#display-name');
  const invite = document.querySelector('#invite');
  const status = document.querySelector('#status');
  const join = document.querySelector('#join');
  const newRoom = document.querySelector('#new-room');
  const conference = document.querySelector('#conference');
  let api = null;
  let loading = null;

  function loadJitsi() {
    if (window.JitsiMeetExternalAPI) return Promise.resolve();
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `https://${DOMAIN}/external_api.js`;
        script.onload = () => {
          if (window.JitsiMeetExternalAPI) resolve();
          else reject(new Error('Jitsi did not provide its meeting API.'));
        };
        script.onerror = () => reject(new Error('Could not load Jitsi. Check your internet connection and try again.'));
        document.head.appendChild(script);
      }).catch(error => {
        loading = null;
        throw error;
      });
    }
    return loading;
  }

  function leave() {
    if (api) {
      api.dispose();
      api = null;
    }
    conference.replaceChildren();
    meeting.hidden = true;
    setup.hidden = false;
    status.textContent = 'You left the call.';
    join.focus();
  }

  newRoom.addEventListener('click', () => {
    if (!window.crypto || !window.crypto.getRandomValues) {
      status.textContent = 'Could not create a room. Open this app on localhost or HTTPS and try again.';
      return;
    }
    roomInput.value = createRoom(window.crypto);
    status.textContent = 'New room created. Join it, then share the invite link.';
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const room = parseRoom(roomInput.value);
    const displayName = nameInput.value.trim();
    if (!displayName) {
      status.textContent = 'Enter a display name.';
      nameInput.focus();
      return;
    }
    if (!room) {
      status.textContent = 'Enter a room code or invite link created by this app.';
      roomInput.focus();
      return;
    }
    join.disabled = true;
    newRoom.disabled = true;
    roomInput.readOnly = true;
    nameInput.readOnly = true;
    status.textContent = 'Loading Jitsi...';
    try {
      await loadJitsi();
      roomInput.value = room;
      invite.value = inviteLink(room);
      setup.hidden = true;
      meeting.hidden = false;
      api = new window.JitsiMeetExternalAPI(DOMAIN, {
        roomName: room,
        parentNode: conference,
        width: '100%',
        height: '100%',
        userInfo: { displayName }
      });
      api.addListener('readyToClose', leave);
      status.textContent = 'Follow the Jitsi prompts to join the meeting.';
    } catch (error) {
      console.error(error);
      if (api) api.dispose();
      api = null;
      conference.replaceChildren();
      meeting.hidden = true;
      setup.hidden = false;
      status.textContent = 'Could not open the call. Check your connection and try again.';
    } finally {
      join.disabled = false;
      newRoom.disabled = false;
      roomInput.readOnly = false;
      nameInput.readOnly = false;
    }
  });

  document.querySelector('#leave').addEventListener('click', leave);
  document.querySelector('#copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(invite.value);
      status.textContent = 'Invite link copied.';
    } catch (error) {
      console.error(error);
      invite.focus();
      invite.select();
      status.textContent = 'Could not copy automatically. The link is selected; copy it manually.';
    }
  });
}

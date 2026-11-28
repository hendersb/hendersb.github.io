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
  const meeting = document.querySelector('#meeting');
  const form = document.querySelector('#join-form');
  const roomInput = document.querySelector('#room');
  const invite = document.querySelector('#invite');
  const status = document.querySelector('#status');
  const newRoom = document.querySelector('#new-room');
  const openCall = document.querySelector('#open-call');

  function prepareRoom(room) {
    roomInput.value = room;
    invite.value = inviteLink(room);
    openCall.href = invite.value;
    meeting.hidden = false;
    status.textContent = 'Room ready. Share the invite link and open the call in Jitsi.';
  }

  roomInput.addEventListener('input', () => {
    meeting.hidden = true;
    status.textContent = '';
  });

  newRoom.addEventListener('click', () => {
    if (!window.crypto || !window.crypto.getRandomValues) {
      status.textContent = 'Could not create a room. Open this app on localhost or HTTPS and try again.';
      return;
    }
    prepareRoom(createRoom(window.crypto));
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const room = parseRoom(roomInput.value);
    if (!room) {
      status.textContent = 'Enter a room code or invite link created by this app.';
      roomInput.focus();
      return;
    }
    prepareRoom(room);
  });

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

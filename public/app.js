const socket = io();

let state = {
  myId: null,
  myName: '',
  roomCode: null,
  room: null,
  isCreator: false
};

// --- AUDIO ---
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

function playTurnBeep() {
  try {
    const ctx = getAudioCtx();
    if (ctx.state === 'suspended') ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(440, ctx.currentTime + 0.15);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  } catch (e) { /* ignore audio errors */ }
}

function triggerVibration() {
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}

// --- UTILITIES ---

function showScreen(screenId) {
  document.querySelectorAll('.screen').forEach(s => {
    s.classList.remove('active');
    s.classList.add('hidden');
  });
  const target = document.getElementById(screenId);
  if (target) {
    target.classList.remove('hidden');
    target.classList.add('active');
  }
}

function formatNumber(num) {
  if (num === null || num === undefined) return '0';
  return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function showToast(message, type = 'info') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerText = message;
  container.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('show'));

  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 400);
  }, 3500);
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('active');
  }
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('active');
  }
}

function animatePot() {
  const el = document.getElementById('main-pot');
  if (!el) return;
  el.classList.remove('chip-bounce');
  void el.offsetWidth; // reflow
  el.classList.add('chip-bounce');
}

function isMyTurn() {
  if (!state.room) return false;
  if (state.room.phase === 'showdown' || state.room.phase === 'waiting') return false;
  if (state.room.currentPlayerIndex < 0) return false;
  const current = state.room.players[state.room.currentPlayerIndex];
  return current && current.id === state.myId;
}

function getMyPlayer() {
  if (!state.room || !state.room.players) return null;
  return state.room.players.find(p => p.id === state.myId);
}

// --- DOM READY ---
document.addEventListener('DOMContentLoaded', () => {

  // Prevent negative numbers
  document.querySelectorAll('input[type="number"]').forEach(input => {
    input.addEventListener('input', e => {
      if (parseFloat(e.target.value) < 0) e.target.value = 0;
    });
  });

  // ===== LOBBY: CREATE ROOM =====
  document.getElementById('create-room-form').addEventListener('submit', e => {
    e.preventDefault();
    const playerName = document.getElementById('create-player-name').value.trim();
    const startingChips = parseInt(document.getElementById('initial-chips').value);
    const smallBlind = parseInt(document.getElementById('small-blind').value);
    const bigBlind = parseInt(document.getElementById('big-blind').value);

    if (!playerName) return showToast('Inserisci il tuo nome', 'error');
    if (!startingChips || startingChips <= 0) return showToast('Le fiches devono essere > 0', 'error');
    if (!smallBlind || smallBlind <= 0 || !bigBlind || bigBlind <= 0) return showToast('I bui devono essere > 0', 'error');
    if (bigBlind <= smallBlind) return showToast('Il Big Blind deve essere maggiore del Small Blind', 'error');

    socket.emit('create-room', { playerName, settings: { startingChips, smallBlind, bigBlind } }, response => {
      if (response && response.success) {
        state.myName = playerName;
        state.roomCode = response.roomCode;
        state.isCreator = true;
        showScreen('waiting-screen');
        updateWaitingScreen();
      } else {
        showToast((response && response.error) || 'Errore nella creazione', 'error');
      }
    });
  });

  // ===== LOBBY: JOIN ROOM =====
  document.getElementById('join-room-form').addEventListener('submit', e => {
    e.preventDefault();
    const roomCode = document.getElementById('room-code').value.trim().toUpperCase();
    const playerName = document.getElementById('join-player-name').value.trim();

    if (!playerName) return showToast('Inserisci il tuo nome', 'error');
    if (!roomCode) return showToast('Inserisci il codice stanza', 'error');

    socket.emit('join-room', { roomCode, playerName }, response => {
      if (response && response.success) {
        state.myName = playerName;
        state.roomCode = roomCode;
        state.isCreator = false;
        showScreen('waiting-screen');
        updateWaitingScreen();
      } else {
        showToast((response && response.error) || 'Stanza non trovata', 'error');
      }
    });
  });

  // ===== WAITING ROOM =====
  document.getElementById('btn-copy-code').addEventListener('click', () => {
    if (state.roomCode) {
      navigator.clipboard.writeText(state.roomCode)
        .then(() => showToast('Codice copiato!', 'success'))
        .catch(() => showToast('Errore nella copia', 'error'));
    }
  });

  document.getElementById('btn-start-game').addEventListener('click', () => {
    if (state.roomCode) socket.emit('start-game', { roomCode: state.roomCode });
  });

  document.getElementById('btn-leave-waiting').addEventListener('click', () => {
    state.roomCode = null;
    state.room = null;
    state.isCreator = false;
    showScreen('lobby-screen');
  });

  // ===== GAME ACTIONS =====
  document.getElementById('btn-fold').addEventListener('click', () => {
    if (isMyTurn()) socket.emit('player-action', { roomCode: state.roomCode, action: 'fold' });
  });

  document.getElementById('btn-check-call').addEventListener('click', () => {
    if (!isMyTurn()) return;
    const myPlayer = getMyPlayer();
    if (!myPlayer) return;
    if (myPlayer.currentBet >= state.room.currentBet) {
      socket.emit('player-action', { roomCode: state.roomCode, action: 'check' });
    } else {
      socket.emit('player-action', { roomCode: state.roomCode, action: 'call' });
    }
  });

  document.getElementById('btn-all-in').addEventListener('click', () => {
    if (isMyTurn()) socket.emit('player-action', { roomCode: state.roomCode, action: 'all-in' });
  });

  document.getElementById('btn-raise').addEventListener('click', () => {
    if (!isMyTurn()) return;
    const amount = parseInt(document.getElementById('raise-input').value);
    if (!amount || amount <= 0) return showToast('Importo non valido', 'error');
    socket.emit('player-action', { roomCode: state.roomCode, action: 'raise', amount });
  });

  // Slider ↔ Input sync
  const raiseSlider = document.getElementById('raise-slider');
  const raiseInput = document.getElementById('raise-input');
  if (raiseSlider && raiseInput) {
    raiseSlider.addEventListener('input', () => { raiseInput.value = raiseSlider.value; });
    raiseInput.addEventListener('input', () => {
      let val = parseInt(raiseInput.value);
      if (val > parseInt(raiseSlider.max)) val = parseInt(raiseSlider.max);
      raiseSlider.value = val;
    });
  }

  // ===== SHOWDOWN: ASSIGN POT =====
  document.getElementById('btn-assign-pot').addEventListener('click', () => {
    const checkboxes = document.querySelectorAll('#showdown-players input[type="checkbox"]:checked');
    const winnerIds = Array.from(checkboxes).map(cb => cb.value);
    if (winnerIds.length === 0) return showToast('Seleziona almeno un vincitore', 'error');
    socket.emit('select-winner', { roomCode: state.roomCode, winnerIds });
  });

  // ===== SETTINGS MODAL =====
  document.getElementById('btn-settings').addEventListener('click', () => {
    if (state.room && state.room.settings) {
      document.getElementById('edit-small-blind').value = state.room.settings.smallBlind;
      document.getElementById('edit-big-blind').value = state.room.settings.bigBlind;
    }
    openModal('settings-modal');
  });

  document.getElementById('settings-form').addEventListener('submit', e => {
    e.preventDefault();
    const smallBlind = parseInt(document.getElementById('edit-small-blind').value);
    const bigBlind = parseInt(document.getElementById('edit-big-blind').value);
    if (!smallBlind || !bigBlind || smallBlind <= 0 || bigBlind <= 0 || bigBlind <= smallBlind) {
      return showToast('Bui non validi', 'error');
    }
    socket.emit('update-settings', { roomCode: state.roomCode, settings: { smallBlind, bigBlind } });
    closeModal('settings-modal');
    showToast('Bui aggiornati!', 'success');
  });

  // ===== ADMIN MODAL =====
  document.getElementById('btn-admin').addEventListener('click', () => {
    populateAdminModal();
    openModal('admin-modal');
  });

  document.getElementById('add-chips-form').addEventListener('submit', e => {
    e.preventDefault();
    const playerId = document.getElementById('select-player').value;
    const amount = parseInt(document.getElementById('add-chips-amount').value);
    if (!playerId || !amount || amount <= 0) return showToast('Dati non validi', 'error');
    socket.emit('add-chips', { roomCode: state.roomCode, playerId, amount });
    closeModal('admin-modal');
    showToast('Fiches aggiunte!', 'success');
  });

  // ===== CLOSE MODALS =====
  document.querySelectorAll('.btn-close-modal').forEach(btn => {
    btn.addEventListener('click', () => {
      const modal = btn.closest('.modal');
      if (modal) closeModal(modal.id);
    });
  });

  // Close on backdrop
  document.querySelectorAll('.modal').forEach(modal => {
    modal.addEventListener('click', e => {
      if (e.target === modal) closeModal(modal.id);
    });
  });

  // Confirm modal cancel
  const btnConfirmCancel = document.getElementById('btn-confirm-cancel');
  if (btnConfirmCancel) btnConfirmCancel.addEventListener('click', () => closeModal('confirm-modal'));
});


// ============================
// RENDER FUNCTIONS
// ============================

function updateWaitingScreen() {
  document.getElementById('display-room-code').innerText = state.roomCode || '----';

  const btnStart = document.getElementById('btn-start-game');

  if (state.room) {
    document.getElementById('display-initial-chips').innerText = formatNumber(state.room.settings.startingChips);
    document.getElementById('display-blinds').innerText = `${formatNumber(state.room.settings.smallBlind)} / ${formatNumber(state.room.settings.bigBlind)}`;
    document.getElementById('connected-players-count').innerText = state.room.players.length;

    // Render player list
    const list = document.getElementById('waiting-players-list');
    list.innerHTML = '';
    state.room.players.forEach(p => {
      const li = document.createElement('li');
      li.className = 'player-list-item';
      const isCreator = p.id === state.room.creatorId;
      li.innerHTML = `
        <span class="player-name">${p.name}</span>
        <span class="player-chips-badge">${formatNumber(p.chips)} fiches</span>
        ${isCreator ? '<span class="creator-badge">👑</span>' : ''}
      `;
      list.appendChild(li);
    });

    // Start button visibility & state
    if (state.isCreator) {
      btnStart.classList.remove('hidden');
      if (state.room.players.length < 2) {
        btnStart.disabled = true;
        btnStart.title = 'Servono almeno 2 giocatori';
      } else {
        btnStart.disabled = false;
        btnStart.title = '';
      }
    } else {
      btnStart.classList.add('hidden');
    }
  } else {
    if (state.isCreator) btnStart.classList.remove('hidden');
    else btnStart.classList.add('hidden');
  }
}

function updateGameScreen() {
  if (!state.room) return;

  const phaseNames = {
    'waiting': 'In Attesa',
    'pre-flop': 'Pre-Flop',
    'flop': 'Flop',
    'turn': 'Turn',
    'river': 'River',
    'showdown': 'Showdown'
  };

  // Top bar
  document.getElementById('game-room-code').innerText = state.roomCode;
  document.getElementById('game-hand-number').innerText = state.room.handNumber || 0;
  document.getElementById('game-phase').innerText = phaseNames[state.room.phase] || state.room.phase;

  // Admin buttons
  const btnSettings = document.getElementById('btn-settings');
  const btnAdmin = document.getElementById('btn-admin');
  if (state.isCreator) {
    btnSettings.classList.remove('hidden');
    btnAdmin.classList.remove('hidden');
  } else {
    btnSettings.classList.add('hidden');
    btnAdmin.classList.add('hidden');
  }

  // Pot
  const potEl = document.getElementById('main-pot');
  if (potEl) {
    const oldPot = parseInt(potEl.dataset.pot || '0');
    const newPot = state.room.pot || 0;
    potEl.innerText = formatNumber(newPot);
    if (oldPot !== newPot) animatePot();
    potEl.dataset.pot = newPot;
  }

  renderPlayers();
  updateActionPanel();
  updateShowdownPanel();
  updateNextHandButton();
}

function renderPlayers() {
  const container = document.getElementById('players-container');
  if (!container) return;
  container.innerHTML = '';

  state.room.players.forEach((p) => {
    const card = document.createElement('div');
    card.className = 'player-card';
    card.dataset.playerId = p.id;

    if (p.isCurrentTurn && state.room.phase !== 'showdown' && state.room.phase !== 'waiting') {
      card.classList.add('active');
    }
    if (p.folded) card.classList.add('folded');
    if (p.id === state.myId) card.classList.add('you');
    if (!p.connected) card.classList.add('disconnected');

    // Badges
    let badges = '';
    if (p.isDealer) badges += '<span class="dealer-badge">D</span>';
    if (p.isSmallBlind) badges += '<span class="sb-badge">SB</span>';
    if (p.isBigBlind) badges += '<span class="bb-badge">BB</span>';

    // Build card
    card.innerHTML = `
      <div class="player-badges">${badges}</div>
      <div class="player-name">${p.name}${p.id === state.myId ? ' <small>(Tu)</small>' : ''}</div>
      <div class="player-chips">💰 ${formatNumber(p.chips)}</div>
      ${p.currentBet > 0 ? `<div class="player-bet">Puntata: ${formatNumber(p.currentBet)}</div>` : ''}
      ${p.folded ? '<div class="player-status-text fold-label">FOLD</div>' : ''}
      ${p.allIn ? '<div class="player-status-text allin-label">ALL-IN</div>' : ''}
      ${!p.connected ? '<div class="player-status-text dc-label">DISCONNESSO</div>' : ''}
    `;

    container.appendChild(card);
  });
}

function updateActionPanel() {
  const panel = document.getElementById('action-panel');
  if (!panel) return;

  if (!isMyTurn()) {
    panel.classList.add('hidden');
    return;
  }

  panel.classList.remove('hidden');

  const myPlayer = getMyPlayer();
  if (!myPlayer) return;

  const amountToCall = Math.max(0, state.room.currentBet - myPlayer.currentBet);

  // Check/Call button
  const btnCheckCall = document.getElementById('btn-check-call');
  if (amountToCall <= 0) {
    btnCheckCall.innerText = '✅ Check';
    btnCheckCall.className = 'btn btn-success btn-action';
  } else {
    const callAmount = Math.min(amountToCall, myPlayer.chips);
    btnCheckCall.innerText = `📞 Call (${formatNumber(callAmount)})`;
    btnCheckCall.className = 'btn btn-success btn-action';
  }

  // Raise controls
  const raiseSlider = document.getElementById('raise-slider');
  const raiseInput = document.getElementById('raise-input');
  const btnRaise = document.getElementById('btn-raise');

  const minRaise = Math.max(state.room.currentBet + state.room.settings.bigBlind, state.room.settings.bigBlind);
  const maxRaise = myPlayer.chips + myPlayer.currentBet;

  if (myPlayer.chips > amountToCall && maxRaise >= minRaise) {
    raiseSlider.min = minRaise;
    raiseSlider.max = maxRaise;
    raiseInput.min = minRaise;
    raiseInput.max = maxRaise;

    const currentVal = parseInt(raiseSlider.value) || 0;
    if (currentVal < minRaise || currentVal > maxRaise) {
      raiseSlider.value = minRaise;
      raiseInput.value = minRaise;
    }

    btnRaise.disabled = false;
    raiseSlider.disabled = false;
    raiseInput.disabled = false;
  } else {
    btnRaise.disabled = true;
    raiseSlider.disabled = true;
    raiseInput.disabled = true;
  }
}

function updateShowdownPanel() {
  const panel = document.getElementById('showdown-panel');
  if (!panel) return;

  if (state.room.phase !== 'showdown') {
    panel.classList.add('hidden');
    return;
  }

  panel.classList.remove('hidden');

  const titleEl = panel.querySelector('h3');
  const descEl = panel.querySelector('p');
  const btnAssign = document.getElementById('btn-assign-pot');
  const playersDiv = document.getElementById('showdown-players');

  if (state.isCreator) {
    if (titleEl) titleEl.innerText = '🏆 Assegna il Piatto';
    if (descEl) descEl.innerText = 'Seleziona il vincitore (o i vincitori per split pot):';
    if (btnAssign) btnAssign.classList.remove('hidden');

    if (playersDiv) {
      playersDiv.innerHTML = '';
      state.room.players.forEach(p => {
        if (!p.folded) {
          const label = document.createElement('label');
          label.className = 'winner-candidate';
          label.innerHTML = `
            <input type="checkbox" value="${p.id}">
            <span>${p.name} (${formatNumber(p.chips)} fiches)</span>
          `;
          playersDiv.appendChild(label);
        }
      });
    }
  } else {
    if (titleEl) titleEl.innerText = '🏆 Showdown';
    if (descEl) descEl.innerText = 'In attesa della decisione del creatore della stanza...';
    if (btnAssign) btnAssign.classList.add('hidden');
    if (playersDiv) playersDiv.innerHTML = '';
  }
}

function updateNextHandButton() {
  let btn = document.getElementById('btn-next-hand');

  // Create dynamically if not present
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'btn-next-hand';
    btn.className = 'btn btn-primary btn-next-hand hidden';
    btn.innerHTML = '🃏 Prossima Mano';
    btn.addEventListener('click', () => {
      socket.emit('next-hand', { roomCode: state.roomCode });
    });
    const table = document.querySelector('.poker-table');
    if (table) table.appendChild(btn);
  }

  // Show only for creator when between hands
  if (state.isCreator && state.room.phase === 'waiting' && state.room.handNumber > 0) {
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
  }
}

function populateAdminModal() {
  if (!state.room) return;

  // Player select for adding chips
  const select = document.getElementById('select-player');
  if (select) {
    select.innerHTML = '';
    state.room.players.forEach(p => {
      if (p.id !== state.myId) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.innerText = `${p.name} (${formatNumber(p.chips)} fiches)`;
        select.appendChild(opt);
      }
    });
  }

  // Kick list
  const adminList = document.getElementById('admin-players-list');
  if (adminList) {
    adminList.innerHTML = '';
    state.room.players.forEach(p => {
      if (p.id !== state.myId) {
        const div = document.createElement('div');
        div.className = 'admin-player-item';
        div.innerHTML = `
          <span>${p.name} — ${formatNumber(p.chips)} fiches</span>
          <button class="btn btn-danger btn-small">Espelli</button>
        `;
        div.querySelector('button').addEventListener('click', () => {
          if (confirm(`Sei sicuro di voler espellere ${p.name}?`)) {
            socket.emit('kick-player', { roomCode: state.roomCode, playerId: p.id });
            closeModal('admin-modal');
          }
        });
        adminList.appendChild(div);
      }
    });
  }
}


// ============================
// SOCKET EVENT HANDLERS
// ============================

socket.on('connect', () => {
  state.myId = socket.id;
  console.log('Connesso al server:', state.myId);
});

socket.on('room-update', roomData => {
  const wasTurn = isMyTurn();
  state.room = roomData;

  // Determine which screen to show
  if (!state.room.gameStarted) {
    // Still in lobby/waiting
    showScreen('waiting-screen');
    updateWaitingScreen();
  } else {
    // Game is active or between hands
    showScreen('game-screen');
    updateGameScreen();

    // Beep + vibrate when it becomes my turn
    if (isMyTurn() && !wasTurn) {
      playTurnBeep();
      triggerVibration();
      showToast('🎯 È il tuo turno!', 'info');
    }
  }
});

socket.on('action-performed', data => {
  const translations = {
    'fold': '❌ Fold',
    'check': '✅ Check',
    'call': '📞 Call',
    'raise': '⬆️ Rilancio',
    'all-in': '🔥 All-In'
  };
  const actionText = translations[data.action] || data.action;
  const amountText = data.amount > 0 ? ` di ${formatNumber(data.amount)}` : '';
  showToast(`${data.playerName}: ${actionText}${amountText}`, 'info');
});

socket.on('hand-ended', data => {
  const names = data.winnerNames.join(', ');
  showToast(`🏆 ${names} ha vinto ${formatNumber(data.potAmount)} fiches!`, 'success');
});

socket.on('player-kicked', data => {
  if (data.playerId === state.myId) {
    alert('Sei stato espulso dalla stanza.');
    state.roomCode = null;
    state.room = null;
    state.isCreator = false;
    showScreen('lobby-screen');
  } else {
    showToast('Un giocatore è stato espulso', 'info');
  }
});

socket.on('error', data => {
  const msg = typeof data === 'string' ? data : (data && data.message ? data.message : 'Errore');
  showToast(msg, 'error');
});

socket.on('disconnect', () => {
  showToast('⚠️ Connessione persa... riconnessione in corso', 'error');
});

socket.io.on('reconnect', () => {
  showToast('✅ Riconnesso!', 'success');
  if (state.roomCode && state.myName) {
    socket.emit('join-room', { roomCode: state.roomCode, playerName: state.myName }, res => {
      if (res && !res.success) {
        showToast('Impossibile rientrare nella stanza', 'error');
        state.roomCode = null;
        state.room = null;
        showScreen('lobby-screen');
      }
    });
  }
});

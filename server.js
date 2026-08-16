const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const PORT = process.env.PORT || 3000;

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));

// In-memory store for rooms
const rooms = new Map();

// Helper to generate a short alphanumeric room code
function generateRoomCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase(); // 6 chars
}

function getLocalIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

// Room State Template
function createInitialRoom(code, settings, creatorId) {
  return {
    code,
    players: [],
    settings: {
      startingChips: settings.startingChips || 1000,
      smallBlind: settings.smallBlind || 10,
      bigBlind: settings.bigBlind || 20
    },
    gameStarted: false,
    pot: 0,
    currentBet: 0,
    currentPlayerIndex: -1,
    dealerIndex: -1,
    phase: 'waiting',
    handNumber: 0,
    creatorId
  };
}

// Find next active player index starting from an index
function getNextActivePlayerIndex(room, startIndex) {
  const numPlayers = room.players.length;
  if (numPlayers === 0) return -1;
  let count = 0;
  let currIndex = (startIndex + 1) % numPlayers;
  while (count < numPlayers) {
    const player = room.players[currIndex];
    if (!player.folded && player.chips >= 0 && (player.chips > 0 || player.currentBet > 0 || player.allIn)) { // allow players with 0 chips if all-in
      return currIndex;
    }
    currIndex = (currIndex + 1) % numPlayers;
    count++;
  }
  return -1;
}

function advancePhase(room) {
  const phases = ['pre-flop', 'flop', 'turn', 'river', 'showdown'];
  const currentIndex = phases.indexOf(room.phase);
  
  if (currentIndex < phases.length - 1) {
    room.phase = phases[currentIndex + 1];
    room.currentBet = 0; // reset current bet for the new phase
    room.players.forEach(p => {
        p.currentBet = 0; // Reset player bets for the round
        p.allIn = p.chips === 0 && !p.folded; // Update all-in status
    });
    
    // Determine who acts first post-flop (small blind or next active player)
    let firstActorIndex = getNextActivePlayerIndex(room, room.dealerIndex);
    room.currentPlayerIndex = firstActorIndex;

    // Reset isCurrentTurn flag
    room.players.forEach((p, index) => {
        p.isCurrentTurn = (index === room.currentPlayerIndex);
    });
  } else {
    room.phase = 'showdown';
    room.currentPlayerIndex = -1;
    room.players.forEach(p => p.isCurrentTurn = false);
  }
}

function areAllBetsMatched(room) {
    const activePlayers = room.players.filter(p => !p.folded && p.chips > 0);
    // If 0 or 1 active player with chips, we move on (everyone else folded or all in)
    if (activePlayers.length <= 1) {
        return true;
    }
    const maxBet = Math.max(...activePlayers.map(p => p.currentBet));
    return activePlayers.every(p => p.currentBet === maxBet);
}


function countActivePlayers(room) {
    return room.players.filter(p => !p.folded).length;
}

function handleNextTurn(room) {
    if (countActivePlayers(room) <= 1) {
        room.phase = 'showdown';
        room.currentPlayerIndex = -1;
        room.players.forEach(p => p.isCurrentTurn = false);
        return;
    }

    if (areAllBetsMatched(room)) {
        // Did everyone have a chance to act?
        // This is complex in real poker (big blind option), but for simplicity:
        // We assume if all bets match the current max bet, we advance phase.
        advancePhase(room);
        if (room.phase === 'showdown') {
            return;
        }
    } else {
        // Move to next player
        room.currentPlayerIndex = getNextActivePlayerIndex(room, room.currentPlayerIndex);
        room.players.forEach((p, index) => {
            p.isCurrentTurn = (index === room.currentPlayerIndex);
        });
    }
}


function startNewHand(room) {
  room.gameStarted = true;
  room.handNumber += 1;
  room.phase = 'pre-flop';
  room.pot = 0;
  room.currentBet = room.settings.bigBlind;

  if (room.players.length < 2) {
      throw new Error("Not enough players to start.");
  }

  // Rotate dealer
  room.dealerIndex = (room.dealerIndex + 1) % room.players.length;

  const smallBlindIndex = (room.dealerIndex + 1) % room.players.length;
  const bigBlindIndex = (room.dealerIndex + 2) % room.players.length;
  room.currentPlayerIndex = (room.dealerIndex + 3) % room.players.length; // Player after BB acts first

  room.players.forEach((player, index) => {
    player.folded = false;
    player.currentBet = 0;
    player.isDealer = (index === room.dealerIndex);
    player.isSmallBlind = (index === smallBlindIndex);
    player.isBigBlind = (index === bigBlindIndex);
    player.isCurrentTurn = (index === room.currentPlayerIndex);
    player.allIn = false;
  });

  // Post blinds
  const sbPlayer = room.players[smallBlindIndex];
  const bbPlayer = room.players[bigBlindIndex];

  const actualSB = Math.min(sbPlayer.chips, room.settings.smallBlind);
  sbPlayer.chips -= actualSB;
  sbPlayer.currentBet = actualSB;
  room.pot += actualSB;

  const actualBB = Math.min(bbPlayer.chips, room.settings.bigBlind);
  bbPlayer.chips -= actualBB;
  bbPlayer.currentBet = actualBB;
  room.pot += actualBB;
  
  room.currentBet = Math.max(actualSB, actualBB);
}

io.on('connection', (socket) => {
  console.log('New client connected:', socket.id);

  socket.on('create-room', ({ playerName, settings }, callback) => {
    try {
      const roomCode = generateRoomCode();
      const room = createInitialRoom(roomCode, settings, socket.id);
      
      const player = {
        id: socket.id,
        name: playerName,
        chips: room.settings.startingChips,
        currentBet: 0,
        folded: false,
        isDealer: false,
        isSmallBlind: false,
        isBigBlind: false,
        isCurrentTurn: false,
        connected: true,
        allIn: false
      };
      
      room.players.push(player);
      rooms.set(roomCode, room);
      
      socket.join(roomCode);
      socket.roomCode = roomCode; // Keep track of the room on the socket object
      
      if (typeof callback === 'function') callback({ success: true, roomCode });
      io.to(roomCode).emit('room-update', room);
    } catch (error) {
      if (typeof callback === 'function') callback({ success: false, error: error.message });
    }
  });

  socket.on('join-room', ({ roomCode, playerName }, callback) => {
    try {
      const room = rooms.get(roomCode);
      if (!room) {
        if (typeof callback === 'function') return callback({ success: false, error: 'Room not found' });
        return;
      }
      if (room.players.length >= 8) {
        if (typeof callback === 'function') return callback({ success: false, error: 'Room is full (max 8 players)' });
        return;
      }
      
      // Check if player is reconnecting (by name for simplicity)
      const existingPlayer = room.players.find(p => p.name === playerName);
      if (existingPlayer) {
          existingPlayer.id = socket.id;
          existingPlayer.connected = true;
          socket.join(roomCode);
          socket.roomCode = roomCode;
          if (typeof callback === 'function') callback({ success: true });
          io.to(roomCode).emit('room-update', room);
          return;
      }

      const player = {
        id: socket.id,
        name: playerName,
        chips: room.settings.startingChips,
        currentBet: 0,
        folded: false,
        isDealer: false,
        isSmallBlind: false,
        isBigBlind: false,
        isCurrentTurn: false,
        connected: true,
        allIn: false
      };
      
      room.players.push(player);
      socket.join(roomCode);
      socket.roomCode = roomCode;
      
      if (typeof callback === 'function') callback({ success: true });
      io.to(roomCode).emit('room-update', room);
    } catch (error) {
      if (typeof callback === 'function') callback({ success: false, error: error.message });
    }
  });

  socket.on('start-game', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room || room.creatorId !== socket.id) return;
    try {
        startNewHand(room);
        io.to(roomCode).emit('room-update', room);
    } catch (err) {
        socket.emit('error', { message: err.message });
    }
  });

  socket.on('player-action', ({ roomCode, action, amount }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    
    const playerIndex = room.players.findIndex(p => p.id === socket.id);
    if (playerIndex === -1 || playerIndex !== room.currentPlayerIndex) return;

    const player = room.players[playerIndex];
    let actualAmount = 0;

    switch (action) {
      case 'fold':
        player.folded = true;
        break;
      case 'check':
        // Only allowed if player's current bet equals room current bet
        if (player.currentBet < room.currentBet) {
            socket.emit('error', { message: 'Cannot check, must match the current bet.'});
            return;
        }
        break;
      case 'call':
        const toCall = room.currentBet - player.currentBet;
        actualAmount = Math.min(toCall, player.chips);
        player.chips -= actualAmount;
        player.currentBet += actualAmount;
        room.pot += actualAmount;
        break;
      case 'raise':
        if (!amount || amount <= room.currentBet) {
             socket.emit('error', { message: 'Invalid raise amount.'});
             return;
        }
        const raiseTotal = amount - player.currentBet;
        actualAmount = Math.min(raiseTotal, player.chips);
        player.chips -= actualAmount;
        player.currentBet += actualAmount;
        room.currentBet = player.currentBet;
        room.pot += actualAmount;
        break;
      case 'all-in':
        actualAmount = player.chips;
        player.chips = 0;
        player.currentBet += actualAmount;
        player.allIn = true;
        room.pot += actualAmount;
        if (player.currentBet > room.currentBet) {
            room.currentBet = player.currentBet;
        }
        break;
      default:
        return;
    }

    io.to(roomCode).emit('action-performed', {
        playerId: player.id,
        playerName: player.name,
        action,
        amount: actualAmount
    });

    handleNextTurn(room);
    io.to(roomCode).emit('room-update', room);
  });

  socket.on('next-hand', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room || room.creatorId !== socket.id) return;
    try {
        startNewHand(room);
        io.to(roomCode).emit('room-update', room);
    } catch (err) {
        socket.emit('error', { message: err.message });
    }
  });

  socket.on('update-settings', ({ roomCode, settings }) => {
    const room = rooms.get(roomCode);
    if (!room || room.creatorId !== socket.id) return;
    
    if (settings.smallBlind !== undefined) room.settings.smallBlind = settings.smallBlind;
    if (settings.bigBlind !== undefined) room.settings.bigBlind = settings.bigBlind;
    
    io.to(roomCode).emit('room-update', room);
  });

  socket.on('select-winner', ({ roomCode, winnerIds }) => {
    const room = rooms.get(roomCode);
    if (!room || room.creatorId !== socket.id) return;
    
    if (!winnerIds || winnerIds.length === 0) return;

    const potShare = Math.floor(room.pot / winnerIds.length);
    const winnerNames = [];

    winnerIds.forEach(winnerId => {
        const winner = room.players.find(p => p.id === winnerId);
        if (winner) {
            winner.chips += potShare;
            winnerNames.push(winner.name);
        }
    });

    const potAmount = room.pot;
    room.pot = 0;
    room.phase = 'waiting';
    room.players.forEach(p => {
        p.currentBet = 0;
        p.isCurrentTurn = false;
    });

    io.to(roomCode).emit('hand-ended', { winnerNames, potAmount });
    io.to(roomCode).emit('room-update', room);
  });

  socket.on('kick-player', ({ roomCode, playerId }) => {
    const room = rooms.get(roomCode);
    if (!room || room.creatorId !== socket.id) return;

    const playerIndex = room.players.findIndex(p => p.id === playerId);
    if (playerIndex !== -1) {
        room.players.splice(playerIndex, 1);
        io.to(roomCode).emit('player-kicked', { playerId });
        
        // Disconnect the kicked socket if they are connected
        const kickedSocket = io.sockets.sockets.get(playerId);
        if (kickedSocket) {
             kickedSocket.leave(roomCode);
        }
        
        io.to(roomCode).emit('room-update', room);
    }
  });

  socket.on('add-chips', ({ roomCode, playerId, amount }) => {
    const room = rooms.get(roomCode);
    if (!room || room.creatorId !== socket.id) return;

    const player = room.players.find(p => p.id === playerId);
    if (player && amount > 0) {
        player.chips += amount;
        io.to(roomCode).emit('room-update', room);
    }
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
    if (socket.roomCode) {
        const room = rooms.get(socket.roomCode);
        if (room) {
            const player = room.players.find(p => p.id === socket.id);
            if (player) {
                player.connected = false;
                
                // If everyone is disconnected, maybe clean up the room after some time.
                // For now, just broadcast the update.
                io.to(socket.roomCode).emit('room-update', room);
            }
        }
    }
  });
});

server.listen(PORT, () => {
  console.log(`Poker Manager Server running on port ${PORT}`);
  console.log('Local IP Addresses:');
  const ips = getLocalIPs();
  ips.forEach(ip => console.log(`  http://${ip}:${PORT}`));
  console.log(`  http://localhost:${PORT}`);
});

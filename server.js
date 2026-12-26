const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.static("public"));

const rooms = new Map();
const COLORS = ["#64d8ff", "#ff6b8a", "#ffd166", "#9b8cff", "#63e6a5",
                "#ff9f5a", "#f78fb3", "#7bdff2", "#c3f584", "#d6a2e8"];
const MODIFIERS = [
  { id: "double", name: "Double Energy", description: "Orbs are worth 2 points." },
  { id: "rapid", name: "Rapid Spawn", description: "Energy orbs appear more often." },
  { id: "speed", name: "Speed Boost", description: "Everyone moves faster." }
];
const W = 900, H = 560, MAX_PLAYERS = 10;

function code() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}
function randomOrb() {
  return { id: crypto.randomUUID(), x: 30 + Math.random() * (W - 60), y: 30 + Math.random() * (H - 60) };
}
function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    round: room.round,
    timeLeft: room.timeLeft,
    modifier: room.modifier,
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, color: p.color, x: p.x, y: p.y, score: p.score
    })),
    orbs: room.orbs,
    votes: Object.fromEntries(room.votes)
  };
}
function broadcast(room) {
  io.to(room.code).emit("state", publicRoom(room));
}
function createRoom(socket, name) {
  let roomCode;
  do { roomCode = code(); } while (rooms.has(roomCode));
  const room = {
    code: roomCode, hostId: socket.id, players: new Map(), phase: "lobby",
    round: 0, timeLeft: 90, modifier: "normal", orbs: Array.from({length: 14}, randomOrb),
    votes: new Map(), phaseTimer: null, tick: null
  };
  rooms.set(roomCode, room);
  addPlayer(room, socket, name);
  return room;
}
function addPlayer(room, socket, name) {
  const p = {
    id: socket.id,
    name: String(name || "Player").trim().slice(0, 16) || "Player",
    color: COLORS[room.players.size % COLORS.length],
    x: 100 + Math.random() * 700, y: 80 + Math.random() * 400,
    score: 0, keys: { up:false, down:false, left:false, right:false }
  };
  room.players.set(socket.id, p);
  socket.join(room.code);
  socket.data.roomCode = room.code;
  socket.emit("joined", { code: room.code, playerId: socket.id });
  broadcast(room);
}
function startRound(room) {
  clearInterval(room.tick);
  clearTimeout(room.phaseTimer);
  room.phase = "playing";
  room.round += 1;
  room.timeLeft = 90;
  room.votes.clear();
  room.orbs = Array.from({length: 14}, randomOrb);
  for (const p of room.players.values()) {
    p.x = 100 + Math.random() * 700;
    p.y = 80 + Math.random() * 400;
    p.score = 0;
    p.keys = { up:false, down:false, left:false, right:false };
  }
  room.tick = setInterval(() => {
    if (room.phase !== "playing") return;
    const speed = room.modifier === "speed" ? 4.5 : 3.2;
    for (const p of room.players.values()) {
      let dx = (p.keys.right ? 1 : 0) - (p.keys.left ? 1 : 0);
      let dy = (p.keys.down ? 1 : 0) - (p.keys.up ? 1 : 0);
      const len = Math.hypot(dx, dy) || 1;
      p.x = Math.max(14, Math.min(W - 14, p.x + dx / len * speed));
      p.y = Math.max(14, Math.min(H - 14, p.y + dy / len * speed));
      for (let i = room.orbs.length - 1; i >= 0; i--) {
        const o = room.orbs[i];
        if (Math.hypot(p.x - o.x, p.y - o.y) < 23) {
          p.score += room.modifier === "double" ? 2 : 1;
          room.orbs.splice(i, 1);
        }
      }
    }
    const spawnChance = room.modifier === "rapid" ? 0.10 : 0.035;
    if (room.orbs.length < 24 && Math.random() < spawnChance) room.orbs.push(randomOrb());
    broadcast(room);
  }, 50);
  room.phaseTimer = setInterval(() => {
    if (room.phase !== "playing") return;
    room.timeLeft -= 1;
    if (room.timeLeft <= 0) beginVote(room);
    else broadcast(room);
  }, 1000);
  broadcast(room);
}
function beginVote(room) {
  clearInterval(room.tick);
  clearInterval(room.phaseTimer);
  room.phase = "vote";
  room.timeLeft = 15;
  room.votes.clear();
  broadcast(room);
  room.phaseTimer = setInterval(() => {
    room.timeLeft -= 1;
    if (room.timeLeft <= 0) {
      clearInterval(room.phaseTimer);
      const counts = {};
      for (const v of room.votes.values()) counts[v] = (counts[v] || 0) + 1;
      const winner = MODIFIERS.slice().sort((a,b) => (counts[b.id] || 0) - (counts[a.id] || 0))[0];
      room.modifier = winner.id;
      startRound(room);
    } else broadcast(room);
  }, 1000);
}
function removePlayer(socket) {
  const room = rooms.get(socket.data.roomCode);
  if (!room) return;
  room.players.delete(socket.id);
  if (!room.players.size) {
    clearInterval(room.tick); clearInterval(room.phaseTimer);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === socket.id) room.hostId = room.players.keys().next().value;
  broadcast(room);
}

io.on("connection", socket => {
  socket.on("createRoom", ({ name }) => {
    if (socket.data.roomCode) return;
    const room = createRoom(socket, name);
    socket.emit("notice", `Room ${room.code} created. Share the code with friends.`);
  });
  socket.on("joinRoom", ({ code: roomCode, name }) => {
    if (socket.data.roomCode) return;
    const room = rooms.get(String(roomCode || "").toUpperCase());
    if (!room) return socket.emit("errorMessage", "Room not found. Check the code.");
    if (room.phase !== "lobby") return socket.emit("errorMessage", "That game has already started.");
    if (room.players.size >= MAX_PLAYERS) return socket.emit("errorMessage", "Room is full (10 players maximum).");
    addPlayer(room, socket, name);
    socket.to(room.code).emit("notice", `${name || "A player"} joined the room.`);
  });
  socket.on("startGame", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || room.phase !== "lobby") return;
    if (room.players.size < 2) return socket.emit("errorMessage", "At least 2 players are required to start.");
    startRound(room);
  });
  socket.on("keys", keys => {
    const room = rooms.get(socket.data.roomCode);
    const p = room && room.players.get(socket.id);
    if (!p || room.phase !== "playing") return;
    for (const k of ["up","down","left","right"]) p.keys[k] = !!keys[k];
  });
  socket.on("vote", id => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== "vote" || !MODIFIERS.some(m => m.id === id)) return;
    room.votes.set(socket.id, id);
    broadcast(room);
  });
  socket.on("disconnect", () => removePlayer(socket));
});

server.listen(PORT, () => console.log(`Arena Clash running on http://localhost:${PORT}`));

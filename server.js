const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(express.static("public"));

app.get("/health", (req, res) => {
  res.json({ ok: true, app: "LA MESA" });
});

const rooms = new Map();

function generateCode() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function publicRoom(room) {
  return {
    code: room.code,
    game: room.game,
    players: room.players.map(p => p.nickname),
    waiting: room.players.length < 2
  };
}

function leaveRoom(socket, roomCode) {
  const room = rooms.get(String(roomCode || "").toUpperCase());
  if (!room) return;

  room.players = room.players.filter(p => p.id !== socket.id);
  socket.leave(room.code);

  if (room.players.length === 0) {
    rooms.delete(room.code);
  } else {
    io.to(room.code).emit("roomUpdate", publicRoom(room));
  }
}

io.on("connection", socket => {

  socket.on("createRoom", ({ nickname, game }, done) => {
    const roomCode = generateCode();

    const room = {
      code: roomCode,
      game: game === "chinchon" ? "chinchon" : "truco",
      players: [{
        id: socket.id,
        nickname: String(nickname || "Jugador").slice(0, 18)
      }]
    };

    rooms.set(roomCode, room);
    socket.join(roomCode);

    done?.({
      ok: true,
      code: roomCode,
      room: publicRoom(room)
    });

    io.to(roomCode).emit("roomUpdate", publicRoom(room));
  });

  socket.on("joinRoom", ({ code, nickname }, done) => {
    const room = rooms.get(String(code || "").toUpperCase());

    if (!room) {
      return done?.({
        ok: false,
        error: "No encontramos esa mesa."
      });
    }

    if (room.players.length >= 2) {
      return done?.({
        ok: false,
        error: "La mesa ya está completa."
      });
    }

    room.players.push({
      id: socket.id,
      nickname: String(nickname || "Jugador").slice(0, 18)
    });

    socket.join(room.code);

    done?.({
      ok: true,
      room: publicRoom(room)
    });

    io.to(room.code).emit("roomUpdate", publicRoom(room));
  });

  socket.on("leaveRoom", ({ code }) => {
    leaveRoom(socket, code);
  });

  socket.on("disconnect", () => {
    for (const room of rooms.values()) {
      if (room.players.some(p => p.id === socket.id)) {
        leaveRoom(socket, room.code);
      }
    }
  });

});

server.listen(PORT, () => {
  console.log("LA MESA funcionando en el puerto " + PORT);
});

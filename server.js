const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));
app.use(express.json());

const salas = new Map();

function generarCodigo() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

io.on("connection", (socket) => {
  socket.on("crearSala", (datos, respuesta) => {
    const codigo = generarCodigo();

    const sala = {
      codigo,
      creador: socket.id,
      juego: datos.juego === "chinchon" ? "chinchon" : "truco",
      privacidad: datos.privacidad === "publica" ? "publica" : "privada",
      jugadoresMaximos: Number(datos.jugadores) === 4 ? 4 : 2,
      puntos: Number(datos.puntos) === 30 ? 30 : 15,
      flor: Boolean(datos.flor),
      entrada: Math.max(0, Number(datos.entrada) || 0),
      torneo: datos.torneo === true,
      jugadores: []
    };

    salas.set(codigo, sala);
    socket.join(codigo);

    sala.jugadores.push({
      id: socket.id,
      nickname: String(datos.nickname || "Jugador").slice(0, 20)
    });

    respuesta({ ok: true, sala: sala });
    io.emit("salasPublicas", obtenerSalasPublicas());
  });

  socket.on("unirseSala", (datos, respuesta) => {
    const codigo = String(datos.codigo || "").toUpperCase();
    const sala = salas.get(codigo);

    if (!sala) return respuesta({ ok: false, mensaje: "La sala no existe." });
    if (sala.jugadores.length >= sala.jugadoresMaximos)
      return respuesta({ ok: false, mensaje: "La sala está completa." });

    if (sala.jugadores.some(j => j.id === socket.id))
      return respuesta({ ok: false, mensaje: "Usted ya está en esta sala." });

    sala.jugadores.push({
      id: socket.id,
      nickname: String(datos.nickname || "Jugador").slice(0, 20)
    });

    socket.join(codigo);

    io.to(codigo).emit("actualizarSala", sala);
    respuesta({ ok: true, sala });
    io.emit("salasPublicas", obtenerSalasPublicas());
  });

  socket.on("salirSala", (codigo) => {
    abandonarSala(socket, codigo);
  });

  socket.on("disconnect", () => {
    for (const codigo of salas.keys()) {
      abandonarSala(socket, codigo);
    }
  });
});

function abandonarSala(socket, codigo) {
  const sala = salas.get(codigo);
  if (!sala) return;

  sala.jugadores = sala.jugadores.filter(j => j.id !== socket.id);
  socket.leave(codigo);

  if (sala.jugadores.length === 0) {
    salas.delete(codigo);
  } else {
    io.to(codigo).emit("actualizarSala", sala);
  }

  io.emit("salasPublicas", obtenerSalasPublicas());
}

function obtenerSalasPublicas() {
  return [...salas.values()]
    .filter(s => s.privacidad === "publica")
    .map(s => ({
      codigo: s.codigo,
      juego: s.juego,
      jugadores: s.jugadores.length,
      jugadoresMaximos: s.jugadoresMaximos,
      entrada: s.entrada,
      puntos: s.puntos,
      flor: s.flor,
      torneo: s.torneo
    }));
}

server.listen(process.env.PORT || 3000, () => {
  console.log("LA MESA está funcionando");
});

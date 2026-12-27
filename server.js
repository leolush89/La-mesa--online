
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json({ limit: "20kb" }));
app.use(express.static("public"));

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Faltan las variables de Supabase en Render.");
  process.exit(1);
}

const supabaseAdmin = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

// ======================================
// AUTENTICACIÓN
// ======================================

async function obtenerUsuario(req, res, next) {
  try {
    const autorizacion = req.headers.authorization || "";

    if (!autorizacion.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Debe iniciar sesión." });
    }

    const token = autorizacion.substring(7);
    const { data, error } = await supabaseAdmin.auth.getUser(token);

    if (error || !data.user) {
      return res.status(401).json({ error: "Sesión inválida o vencida." });
    }

    req.usuario = data.user;
    next();
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Error al verificar la sesión." });
  }
}

// ======================================
// ADMINISTRADORES
// ======================================

async function verificarAdministrador(req, res, next) {
  try {
    const { data, error } = await supabaseAdmin
      .from("administradores")
      .select("usuario_id")
      .eq("usuario_id", req.usuario.id)
      .maybeSingle();

    if (error) {
      console.error(error);
      return res.status(500).json({ error: "No se pudo verificar el permiso." });
    }

    if (!data) {
      return res.status(403).json({ error: "No tiene autorización para acceder." });
    }

    next();
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Error interno." });
  }
}

// ======================================
// DATOS PERSONALES
// ======================================

app.post("/api/registro/datos-personales", obtenerUsuario, async (req, res) => {
  try {
    const nombre = String(
      req.body.nombre_completo || req.body.nombre || ""
    ).trim();

    const dni = String(req.body.dni || "").replace(/\D/g, "");

    if (nombre.length < 3) {
      return res.status(400).json({ error: "Ingrese nombre y apellido." });
    }

    if (dni.length < 7 || dni.length > 8) {
      return res.status(400).json({ error: "El DNI no es válido." });
    }

    const { error } = await supabaseAdmin
      .from("datos_personales")
      .upsert({
        id: req.usuario.id,
        nombre_completo: nombre,
        dni
      }, {
        onConflict: "id"
      });

    if (error) {
      console.error(error);
      return res.status(400).json({
        error: "No se pudieron guardar los datos personales."
      });
    }

    return res.json({ correcto: true });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Error interno al guardar los datos." });
  }
});

// ======================================
// PANEL ADMINISTRATIVO
// ======================================

app.get(
  "/api/admin/verificaciones",
  obtenerUsuario,
  verificarAdministrador,
  async (req, res) => {
    try {
      const { data, error } = await supabaseAdmin
        .from("datos_personales")
        .select("id,nombre_completo,dni,creado_en,identidad_verificada,verificado_en,estado_verificacion")
        .order("creado_en", { ascending: false });

      if (error) throw error;

      return res.json({ verificaciones: data || [] });
    } catch (error) {
      console.error(error);
      return res.status(500).json({
        error: "No se pudieron cargar las verificaciones."
      });
    }
  }
);

app.post(
  "/api/admin/verificaciones/decidir",
  obtenerUsuario,
  verificarAdministrador,
  async (req, res) => {
    try {
      const id = String(req.body.id || "");
      const estado = String(req.body.estado || "");

      if (!id || !["aprobada", "rechazada"].includes(estado)) {
        return res.status(400).json({ error: "Decisión no válida." });
      }

      const { data, error } = await supabaseAdmin
        .from("datos_personales")
        .update({
          estado_verificacion: estado,
          identidad_verificada: estado === "aprobada",
          verificado_en: new Date().toISOString()
        })
        .eq("id", id)
        .select("id,estado_verificacion,identidad_verificada")
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        return res.status(404).json({ error: "No se encontró el usuario." });
      }

      return res.json({ correcto: true, usuario: data });
    } catch (error) {
      console.error(error);
      return res.status(500).json({
        error: "No se pudo actualizar la verificación."
      });
    }
  }
);

// ======================================
// SALAS
// ======================================

const salas = new Map();

function generarCodigo() {
  let codigo;
  do {
    codigo = crypto.randomBytes(4).toString("hex").toUpperCase();
  } while (salas.has(codigo));
  return codigo;
}

function datosSala(sala) {
  return {
    codigo: sala.codigo,
    creador: sala.creador,
    juego: sala.juego,
    tipoJuego: sala.juego,
    privacidad: sala.privacidad,
    cantidadJugadores: sala.jugadoresMaximos,
    jugadoresMaximos: sala.jugadoresMaximos,
    puntos: sala.puntos,
    flor: sala.flor,
    modalidad: sala.modalidad,
    entrada: 0,
    torneo: sala.torneo,
    estado: sala.estado,
    jugadores: sala.jugadores.map(j => ({
      nickname: j.nickname
    }))
  };
}

function obtenerSalasPublicas() {
  return Array.from(salas.values())
    .filter(sala => sala.privacidad === "publica")
    .map(sala => datosSala(sala));
}

function actualizarSalasPublicas() {
  io.emit("salasPublicasActualizadas", obtenerSalasPublicas());
}

function actualizarSala(sala) {
  io.to(sala.codigo).emit("actualizarSala", datosSala(sala));
}

function abandonarSala(socket) {
  for (const [codigo, sala] of salas.entries()) {
    const indice = sala.jugadores.findIndex(j => j.id === socket.id);

    if (indice === -1) continue;

    sala.jugadores.splice(indice, 1);
    socket.leave(codigo);

    if (sala.jugadores.length === 0) {
      salas.delete(codigo);
    } else {
      if (sala.creador === socket.id) {
        sala.creador = sala.jugadores[0].id;
      }
      actualizarSala(sala);
    }

    actualizarSalasPublicas();
    return true;
  }

  return false;
}

// ======================================
// MOTOR DEL TRUCO ARGENTINO
// ======================================

function crearMazoTruco() {
  const palos = ["espada", "basto", "oro", "copa"];
  const valores = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12];
  const mazo = [];

  for (const palo of palos) {
    for (const valor of valores) {
      mazo.push({ valor, palo });
    }
  }

  return mazo;
}

function fuerzaCarta(carta) {
  const clave = `${carta.valor}-${carta.palo}`;

  const orden = [
    "1-espada",
    "1-basto",
    "7-espada",
    "7-oro",
    "3-espada",
    "3-basto",
    "3-oro",
    "3-copa",
    "2-espada",
    "2-basto",
    "2-oro",
    "2-copa",
    "1-oro",
    "1-copa",
    "12-espada",
    "12-basto",
    "12-oro",
    "12-copa",
    "11-espada",
    "11-basto",
    "11-oro",
    "11-copa",
    "10-espada",
    "10-basto",
    "10-oro",
    "10-copa",
    "7-basto",
    "7-copa",
    "6-espada",
    "6-basto",
    "6-oro",
    "6-copa",
    "5-espada",
    "5-basto",
    "5-oro",
    "5-copa",
    "4-espada",
    "4-basto",
    "4-oro",
    "4-copa"
  ];

  return orden.indexOf(clave);
}

function mezclarMazo(mazo) {
  for (let i = mazo.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [mazo[i], mazo[j]] = [mazo[j], mazo[i]];
  }

  return mazo;
}

function repartirCartas(sala) {
  const mazo = mezclarMazo(crearMazoTruco());

  sala.jugadores.forEach((jugador, indice) => {
    jugador.cartas = mazo.slice(indice * 3, indice * 3 + 3);
    jugador.cartasJugadas = [];
  });

  sala.cartasJugadas = [];
  sala.bazaActual = [];
  sala.turno = 0;
  sala.ronda = 1;
  sala.bazas = [0, 0];
  if (!sala.marcador) sala.marcador = [0, 0];
  sala.mano = 0;
  sala.estado = "Jugando";
  sala.apuestaTruco = 1;
  sala.cantoPendiente = null;
}

function puntosEnvido(cartas) {
  const grupos = {};

  cartas.forEach(carta => {
    if (!grupos[carta.palo]) grupos[carta.palo] = [];

    const valor = carta.valor >= 10 ? 0 : carta.valor;
    grupos[carta.palo].push(valor);
  });

  let mejor = 0;

  for (const valores of Object.values(grupos)) {
    valores.sort((a, b) => b - a);

    if (valores.length >= 2) {
      mejor = Math.max(mejor, 20 + valores[0] + valores[1]);
    } else {
      mejor = Math.max(mejor, valores[0] || 0);
    }
  }

  return mejor;
}
  const grupos = {};

  cartas.forEach(carta => {
    if (!grupos[carta.palo]) grupos[carta.palo] = [];
    grupos[carta.palo].push(Math.min(carta.valor, 7));
  });

  let mejor = 0;

  for (const valores of Object.values(grupos)) {
    if (valores.length >= 2) {
      valores.sort((a, b) => b - a);
      mejor = Math.max(mejor, 20 + valores[0] + valores[1]);
    } else {
      mejor = Math.max(mejor, valores[0] || 0);
    }
  }

  return mejor;
}

function equipoJugador(indice, cantidad) {
  return cantidad === 2 ? indice : indice % 2;
}

function resolverBazaTruco(sala) {
  const jugadas = sala.bazaActual || [];

  if (jugadas.length !== sala.jugadores.length) return null;

  let mejorFuerza = -1;
  let ganador = null;
  let empate = false;

  for (const jugada of jugadas) {
    const fuerza = fuerzaCarta(jugada.carta);

    if (fuerza > mejorFuerza) {
      mejorFuerza = fuerza;
      ganador = jugada;
      empate = false;
    } else if (fuerza === mejorFuerza) {
      empate = true;
    }
  }

  if (empate) return -1;

  return equipoJugador(ganador.indiceJugador, sala.jugadores.length);
}

function enviarEstadoPartida(sala) {
  sala.jugadores.forEach((jugador, indice) => {
    io.to(jugador.id).emit("partidaActualizada", {
      codigo: sala.codigo,
      estado: sala.estado,
      turno: sala.turno,
      ronda: sala.ronda,
      mano: sala.mano,
      bazas: sala.bazas,
      mano: sala.mano,
ronda: sala.ronda,
      puntos: sala.marcador || [0, 0],
metaPuntos: sala.puntos,
      cartas: jugador.cartas || [],
      cartasJugadas: sala.cartasJugadas || [],
      esMiTurno: sala.turno === indice
    });
  });
}

function iniciarPartidaTruco(sala) {
  function jugarCartaTruco(sala, socket, indiceCarta) {
  if (sala.estado !== "Jugando") return { error: "La mano terminó. Espere la siguiente." };

  const indiceJugador = sala.jugadores.findIndex(j => j.id === socket.id);

  if (indiceJugador === -1) return { error: "Usted no está en esta sala." };
  if (indiceJugador !== sala.turno) return { error: "No es su turno." };

  const jugador = sala.jugadores[indiceJugador];

  if (!Number.isInteger(indiceCarta) || indiceCarta < 0 || indiceCarta >= jugador.cartas.length) {
    return { error: "Carta inválida." };
  }

  const carta = jugador.cartas.splice(indiceCarta, 1)[0];

  const jugada = {
    jugador: jugador.nickname,
    indiceJugador,
    carta
  };

  sala.bazaActual.push(jugada);

  sala.cartasJugadas.push({
    jugador: jugador.nickname,
    carta
  });

  jugador.cartasJugadas.push(carta);

  if (sala.bazaActual.length === sala.jugadores.length) {
  const ganador = resolverBazaTruco(sala);

  if (ganador !== null && ganador !== -1) {
  sala.bazas[ganador]++;
  sala.turno = ganador;
} else {
  sala.turno = sala.mano;
}

sala.bazaActual = [];
sala.ronda++;

if (
  sala.bazas[0] >= 2 ||
  sala.bazas[1] >= 2 ||
  sala.ronda > 3
) {
  let ganadorMano = null;

  if (sala.bazas[0] > sala.bazas[1]) {
    ganadorMano = 0;
  } else if (sala.bazas[1] > sala.bazas[0]) {
    ganadorMano = 1;
  } else {
    ganadorMano = sala.mano;
  }

  sala.marcador[ganadorMano] += sala.apuestaTruco;
  sala.estado = "Esperando nueva mano";
}
} else {
  sala.turno = (sala.turno + 1) % sala.jugadores.length;
  }


  enviarEstadoPartida(sala);
function enviarEstadoPartida(sala) {
  sala.jugadores.forEach((jugador, indice) => {
    io.to(jugador.id).emit("partidaActualizada", {
      codigo: sala.codigo,
      estado: sala.estado,
      turno: sala.turno,
      ronda: sala.ronda,
      mano: sala.mano,
      bazas: sala.bazas,
      puntos: sala.marcador || [0, 0],
      metaPuntos: sala.puntos,
      cartas: jugador.cartas || [],
      cartasJugadas: sala.cartasJugadas || [],
      esMiTurno: sala.turno === indice
    });
  });
}

function iniciarPartidaTruco(sala) {
  if (sala.juego !== "truco") return;
  if (sala.jugadores.length !== sala.jugadoresMaximos) return;

  repartirCartas(sala);
  enviarEstadoPartida(sala);
  actualizarSala(sala);

  console.log("Partida de truco iniciada:", sala.codigo);
}

function jugarCartaTruco(sala, socket, indiceCarta) {
  if (sala.estado !== "Jugando") {
    return { error: "La mano terminó. Espere la siguiente." };
  }

  const indiceJugador = sala.jugadores.findIndex(
    jugador => jugador.id === socket.id
  );

  if (indiceJugador === -1) {
    return { error: "Usted no está en esta sala." };
  }

  if (indiceJugador !== sala.turno) {
    return { error: "No es su turno." };
  }

  const jugador = sala.jugadores[indiceJugador];

  if (
    !Number.isInteger(indiceCarta) ||
    indiceCarta < 0 ||
    indiceCarta >= jugador.cartas.length
  ) {
    return { error: "Carta inválida." };
  }

  const carta = jugador.cartas.splice(indiceCarta, 1)[0];

  const jugada = {
    jugador: jugador.nickname,
    indiceJugador,
    carta
  };

  sala.bazaActual.push(jugada);

  sala.cartasJugadas.push({
    jugador: jugador.nickname,
    carta
  });

  jugador.cartasJugadas.push(carta);

  if (sala.bazaActual.length === sala.jugadores.length) {
    const ganador = resolverBazaTruco(sala);

    if (ganador !== null && ganador !== -1) {
      sala.bazas[ganador]++;
      sala.turno = ganador;
    } else {
      sala.turno = sala.mano;
    }

    sala.bazaActual = [];
    sala.ronda++;

    if (
      sala.bazas[0] >= 2 ||
      sala.bazas[1] >= 2 ||
      sala.ronda > 3
    ) {
      let ganadorMano;

      if (sala.bazas[0] > sala.bazas[1]) {
        ganadorMano = 0;
      } else if (sala.bazas[1] > sala.bazas[0]) {
        ganadorMano = 1;
      } else {
        ganadorMano = sala.mano;
      }

      sala.marcador[ganadorMano] += sala.apuestaTruco;
      sala.estado = "Esperando nueva mano";
    }
  } else {
    sala.turno = (sala.turno + 1) % sala.jugadores.length;
  }

  enviarEstadoPartida(sala);
  actualizarSala(sala);

  return { ok: true };
}

// ======================================
// CONEXIONES SOCKET.IO
// ======================================

io.on("connection", socket => {
  socket.on("jugarCarta", (datos, responder) => {
  const sala = salas.get(datos?.codigo);

  if (!sala) {
    if (typeof responder === "function") responder({ error: "La sala no existe." });
    return;
  }

  const resultado = jugarCartaTruco(sala, socket, datos?.indiceCarta);

  if (typeof responder === "function") responder(resultado);
});
  socket.on("nuevaMano", (datos, responder) => {
  const sala = salas.get(datos?.codigo);

  if (!sala) {
    if (typeof responder === "function") responder({ error: "La sala no existe." });
    return;
  }

  if (sala.estado !== "Esperando nueva mano") {
  if (typeof responder === "function") {
    responder({ error: "La mano ya fue iniciada o todavía no terminó." });
  }
  return;
}

sala.estado = "Iniciando nueva mano";
    if (typeof responder === "function") responder({ error: "La mano todavía no terminó." });
    return;
  }

  const indiceJugador = sala.jugadores.findIndex(j => j.id === socket.id);

  if (indiceJugador === -1) {
    if (typeof responder === "function") responder({ error: "Usted no está en esta sala." });
    return;
  }

  if (sala.marcador.some(p => p >= sala.puntos)) {
  sala.estado = "Finalizada";
  actualizarSala(sala);
  enviarEstadoPartida(sala);
  if (typeof responder === "function") responder({ ok: true, finalizada: true });
  return;
  }
    sala.estado = "Finalizada";
    actualizarSala(sala);
    enviarEstadoPartida(sala);

    if (typeof responder === "function") responder({ ok: true, finalizada: true });
    return;
  }

  sala.mano = (sala.mano + 1) % sala.jugadores.length;
  repartirCartas(sala);
  enviarEstadoPartida(sala);
  actualizarSala(sala);

  if (typeof responder === "function") responder({ ok: true });
});
  console.log("Jugador conectado:", socket.id);

  // SALAS PÚBLICAS: admite evento y callback
  socket.on("salasPublicas", respuesta => {
    const salasPublicas = obtenerSalasPublicas();

    if (typeof respuesta === "function") {
      respuesta({ salas: salasPublicas });
    } else {
      socket.emit("salasPublicasActualizadas", salasPublicas);
    }
  });

  // CREAR SALA
  socket.on("crearSala", (datos, respuesta) => {
    try {
      if (!datos || !datos.nickname) {
        return respuesta?.({ error: "Debe iniciar sesión para crear una sala." });
      }

      const juego = String(datos.juego || "").toLowerCase();
      const privacidad = String(
        datos.privacidad || datos.tipo || ""
      ).toLowerCase();

      const jugadoresMaximos = Number(
        datos.jugadoresMaximos || datos.jugadores || 2
      );

      const puntos = Number(datos.puntos);

      if (![2, 4].includes(jugadoresMaximos)) {
        return respuesta?.({ error: "Cantidad de jugadores no válida." });
      }

      if (!["truco", "chinchon"].includes(juego)) {
        return respuesta?.({ error: "Juego no válido." });
      }

      if (!["publica", "privada"].includes(privacidad)) {
        return respuesta?.({ error: "Tipo de sala no válido." });
      }

      if (![15, 30].includes(puntos)) {
        return respuesta?.({ error: "Puntuación no válida." });
      }

      abandonarSala(socket);

      const codigo = generarCodigo();

      const sala = {
        codigo,
        creador: socket.id,
        juego,
        privacidad,
        jugadoresMaximos,
        puntos,
        flor: datos.flor === true || datos.flor === "si" ? "con" : "sin",
        modalidad: datos.modalidad || "normal",
        entrada: 0,
        torneo: Boolean(datos.torneo),
        estado: "Esperando jugadores",
        jugadores: [{
          id: socket.id,
          nickname: String(datos.nickname).slice(0, 20)
        }]
      };

      salas.set(codigo, sala);
      socket.join(codigo);

      actualizarSalasPublicas();

      return respuesta?.({
        correcto: true,
        sala: datosSala(sala)
      });
    } catch (error) {
      console.error("Error creando sala:", error);
      return respuesta?.({ error: "No se pudo crear la sala." });
    }
  });

  // UNIRSE A SALA
  socket.on("unirseSala", (datos, respuesta) => {
    try {
      const codigo = String(datos?.codigo || "").trim().toUpperCase();
      const nickname = String(datos?.nickname || "").trim().slice(0, 20);

      if (!codigo || !nickname) {
        return respuesta?.({ error: "Complete los datos para ingresar." });
      }

      const sala = salas.get(codigo);

      if (!sala) {
        return respuesta?.({ error: "La sala no existe o ya fue cerrada." });
      }

      if (sala.jugadores.some(j => j.id === socket.id)) {
        return respuesta?.({ sala: datosSala(sala) });
      }

      if (sala.jugadores.length >= sala.jugadoresMaximos) {
        return respuesta?.({ error: "La sala está completa." });
      }

      abandonarSala(socket);

      sala.jugadores.push({ id: socket.id, nickname });
socket.join(codigo);

iniciarPartidaTruco(sala);

actualizarSala(sala);
actualizarSalasPublicas();

      return respuesta?.({
        correcto: true,
        sala: datosSala(sala)
      });
    } catch (error) {
      console.error("Error ingresando a sala:", error);
      return respuesta?.({ error: "No se pudo ingresar a la sala." });
    }
  });

  // SALIR DE SALA: admite el objeto que envía el HTML
  socket.on("salirSala", (datos, respuesta) => {
    const codigo = typeof datos === "string"
      ? datos
      : String(datos?.codigo || "");

    const salio = abandonarSala(socket);

    if (typeof respuesta === "function") {
      respuesta({
        correcto: true,
        codigo,
        mensaje: salio ? "Salió de la sala." : "Ya no estaba en la sala."
      });
    }
  });

  socket.on("disconnect", () => {
    abandonarSala(socket);
    console.log("Jugador desconectado:", socket.id);
  });
});

// ======================================
// INICIO
// ======================================

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`LA MESA funcionando en puerto ${PORT}`);
});

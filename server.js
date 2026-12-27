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
      return res.status(500).json({
        error: "No se pudo verificar el permiso."
      });
    }

    if (!data) {
      return res.status(403).json({
        error: "No tiene autorización para acceder."
      });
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

app.post(
  "/api/registro/datos-personales",
  obtenerUsuario,
  async (req, res) => {
    try {
      const nombre = String(
        req.body.nombre_completo || req.body.nombre || ""
      ).trim();

      const dni = String(req.body.dni || "").replace(/\D/g, "");

      if (nombre.length < 3) {
        return res.status(400).json({
          error: "Ingrese nombre y apellido."
        });
      }

      if (dni.length < 7 || dni.length > 8) {
        return res.status(400).json({
          error: "El DNI no es válido."
        });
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
      return res.status(500).json({
        error: "Error interno al guardar los datos."
      });
    }
  }
);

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
        .select(
          "id,nombre_completo,dni,creado_en,identidad_verificada,verificado_en,estado_verificacion"
        )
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
        return res.status(400).json({
          error: "Decisión no válida."
        });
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
        return res.status(404).json({
          error: "No se encontró el usuario."
        });
      }

      return res.json({
        correcto: true,
        usuario: data
      });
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
    .map(datosSala);
}

function actualizarSalasPublicas() {
  io.emit("salasPublicasActualizadas", obtenerSalasPublicas());
}

function actualizarSala(sala) {
  io.to(sala.codigo).emit("actualizarSala", datosSala(sala));
}

function abandonarSala(socket) {
  for (const [codigo, sala] of salas.entries()) {
    const indice = sala.jugadores.findIndex(
      jugador => jugador.id === socket.id
    );

    if (indice === -1) continue;

    sala.jugadores.splice(indice, 1);
    socket.leave(codigo);

    if (sala.jugadores.length === 0) {
      salas.delete(codigo);
    } else {
      if (sala.creador === socket.id) {
        sala.creador = sala.jugadores[0].id;
      }

      if (sala.juego === "truco") {
        sala.estado = "Esperando jugadores";
      }

      actualizarSala(sala);
    }
    // ======================================
// MOTOR DEL TRUCO ARGENTINO
// ======================================

function crearMazoTruco() {
  const mazo = [];
  const palos = ["espada", "basto", "oro", "copa"];

  for (const palo of palos) {
    for (let valor = 1; valor <= 7; valor++) {
      mazo.push({ palo, valor });
    }

    for (let valor = 10; valor <= 12; valor++) {
      mazo.push({ palo, valor });
    }
  }

  return mazo;
}

function fuerzaCarta(carta) {
  if (carta.valor === 1 && carta.palo === "espada") return 14;
  if (carta.valor === 1 && carta.palo === "basto") return 13;
  if (carta.valor === 7 && carta.palo === "espada") return 12;
  if (carta.valor === 7 && carta.palo === "oro") return 11;
  if (carta.valor === 3) return 10;
  if (carta.valor === 2) return 9;
  if (carta.valor === 1) return 8;
  if (carta.valor === 12) return 7;
  if (carta.valor === 11) return 6;
  if (carta.valor === 10) return 5;
  if (carta.valor === 7) return 4;
  if (carta.valor === 6) return 3;
  if (carta.valor === 5) return 2;
  if (carta.valor === 4) return 1;

  return 0;
}

function mezclarMazo(mazo) {
  const cartas = [...mazo];

  for (let i = cartas.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cartas[i], cartas[j]] = [cartas[j], cartas[i]];
  }

  return cartas;
}

function repartirCartas(sala) {
  const cantidad = sala.jugadores.length;
  const mano = Number.isInteger(sala.mano) ? sala.mano : 0;

  const mazo = mezclarMazo(crearMazoTruco());

  sala.jugadores.forEach((jugador, indice) => {
    jugador.cartas = mazo.slice(indice * 3, indice * 3 + 3);
    jugador.cartasJugadas = [];
  });

  sala.cartasJugadas = [];
  sala.bazaActual = [];
  sala.turno = mano % cantidad;
  sala.mano = mano % cantidad;
  sala.ronda = 1;
  sala.bazas = [0, 0];

  if (!Array.isArray(sala.marcador)) {
    sala.marcador = [0, 0];
  }

  sala.estado = "Jugando";
  sala.apuestaTruco = 1;
  sala.cantoPendiente = null;
}

function puntosEnvido(cartas) {
  const grupos = {};

  cartas.forEach(carta => {
    if (!grupos[carta.palo]) {
      grupos[carta.palo] = [];
    }

    grupos[carta.palo].push(
      carta.valor >= 10 ? 0 : carta.valor
    );
  });

  let mejor = 0;

  for (const valores of Object.values(grupos)) {
    if (valores.length >= 2) {
      valores.sort((a, b) => b - a);
      mejor = Math.max(
        mejor,
        20 + valores[0] + valores[1]
      );
    } else {
      mejor = Math.max(mejor, valores[0]);
    }
  }

  return mejor;
}

function resolverBazaTruco(sala) {
  if (sala.bazaActual.length !== 2) {
    return null;
  }

  const primera = sala.bazaActual[0];
  const segunda = sala.bazaActual[1];

  const fuerzaPrimera = fuerzaCarta(primera.carta);
  const fuerzaSegunda = fuerzaCarta(segunda.carta);

  if (fuerzaPrimera > fuerzaSegunda) {
    return primera.jugador;
  }

  if (fuerzaSegunda > fuerzaPrimera) {
    return segunda.jugador;
  }

  return -1;
}

function resolverGanadorMano(sala) {
  const resultados = sala.resultadosBazas || [];

  if (resultados.length < 2) return null;

  const [primera, segunda] = resultados;

  if (primera === segunda && primera !== -1) {
    return primera;
  }

  if (primera === -1 && segunda === -1) {
    return sala.mano;
  }

  if (primera !== -1 && segunda === -1) {
    return primera;
  }

  if (primera === -1 && segunda !== -1) {
    return segunda;
  }

  if (resultados.length < 3) return null;

  return resultados[2] === -1
    ? sala.mano
    : resultados[2];
}

function enviarEstadoPartida(sala) {
  if (!sala || sala.juego !== "truco") return;

  sala.jugadores.forEach((jugador, indice) => {
    io.to(jugador.id).emit("partidaActualizada", {
      codigo: sala.codigo,
      estado: sala.estado,
      jugadores: sala.jugadores.map(j => ({
        nickname: j.nickname
      })),
      misCartas: jugador.cartas || [],
      cartasJugadas: sala.cartasJugadas || [],
      turno: sala.turno,
      miIndice: indice,
      mano: sala.mano,
      ronda: sala.ronda,
      bazas: sala.bazas,
      puntos: sala.marcador || [0, 0],
      metaPuntos: sala.puntos,
      apuestaTruco: sala.apuestaTruco || 1,
      cantoPendiente: sala.cantoPendiente
    });
  });
}

function iniciarPartidaTruco(sala) {
  if (
    !sala ||
    sala.juego !== "truco" ||
    sala.jugadores.length !== 2 ||
    sala.estado === "Jugando"
  ) {
    return;
  }

  sala.mano = Number.isInteger(sala.mano) ? sala.mano : 0;
  sala.marcador = Array.isArray(sala.marcador)
    ? sala.marcador
    : [0, 0];

  repartirCartas(sala);
  enviarEstadoPartida(sala);
}

function jugarCartaTruco(sala, socket, indiceCarta) {
  if (!sala || sala.estado !== "Jugando") {
    return { error: "La partida no está en juego." };
  }

  if (sala.jugadores.length !== 2) {
    return { error: "El Truco requiere dos jugadores." };
  }

  const indiceJugador = sala.jugadores.findIndex(
    jugador => jugador.id === socket.id
  );

  if (indiceJugador === -1) {
    return { error: "Usted no pertenece a esta sala." };
  }

  if (indiceJugador !== sala.turno) {
    return { error: "No es su turno." };
  }

  if (
    !Number.isInteger(indiceCarta) ||
    indiceCarta < 0 ||
    indiceCarta >= sala.jugadores[indiceJugador].cartas.length
  ) {
    return { error: "La carta seleccionada no es válida." };
  }

  const jugador = sala.jugadores[indiceJugador];
  const carta = jugador.cartas.splice(indiceCarta, 1)[0];

  const jugada = {
    jugador: indiceJugador,
    carta
  };

  sala.bazaActual.push(jugada);
  sala.cartasJugadas.push(jugada);
  jugador.cartasJugadas.push(carta);

  if (sala.bazaActual.length === 1) {
    sala.turno = (indiceJugador + 1) % 2;
  } else {
    const ganador = resolverBazaTruco(sala);

    if (ganador !== -1) {
      sala.bazas[ganador]++;
      sala.turno = ganador;
    } else {
      sala.turno = sala.mano;
    }

    sala.bazaActual = [];
    sala.ronda++;

    const ganadorMano = resolverGanadorMano(sala);

    if (ganadorMano !== null) {
      sala.marcador[ganadorMano] += sala.apuestaTruco;
      sala.estado = "Esperando nueva mano";
    }
  }

  enviarEstadoPartida(sala);
  actualizarSala(sala);

  return { correcto: true };
}

    actualizarSalasPublicas();
    return true;
  }

  return false;
}
// ======================================
// CONEXIONES SOCKET.IO
// ======================================

io.on("connection", socket => {
  console.log("Jugador conectado:", socket.id);

  // JUGAR CARTA
  socket.on("jugarCarta", (datos, respuesta) => {
    try {
      const sala = salas.get(
        String(datos?.codigo || "").trim().toUpperCase()
      );

      if (!sala) {
        return respuesta?.({ error: "La sala no existe." });
      }

      const resultado = jugarCartaTruco(
        sala,
        socket,
        Number(datos.indice)
      );

      if (typeof respuesta === "function") {
        respuesta(resultado);
      }
    } catch (error) {
      console.error("Error al jugar carta:", error);
      respuesta?.({ error: "No se pudo jugar la carta." });
    }
  });

  // NUEVA MANO
  socket.on("nuevaMano", (datos, respuesta) => {
    try {
      const codigo = String(
        datos?.codigo || ""
      ).trim().toUpperCase();

      const sala = salas.get(codigo);

      if (!sala) {
        return respuesta?.({ error: "La sala no existe." });
      }

      if (!sala.jugadores.some(j => j.id === socket.id)) {
        return respuesta?.({ error: "Usted no pertenece a esta sala." });
      }

      if (sala.estado !== "Esperando nueva mano") {
        return respuesta?.({
          error: "La mano todavía no terminó."
        });
      }

      if (sala.marcador.some(p => p >= sala.puntos)) {
        sala.estado = "Finalizada";
        enviarEstadoPartida(sala);
        actualizarSala(sala);
        return respuesta?.({
          correcto: true,
          finalizada: true
        });
      }

      sala.estado = "Iniciando nueva mano";
      sala.mano = (sala.mano + 1) % 2;

      repartirCartas(sala);
      enviarEstadoPartida(sala);
      actualizarSala(sala);

      return respuesta?.({ correcto: true });
    } catch (error) {
      console.error("Error iniciando nueva mano:", error);
      return respuesta?.({
        error: "No se pudo iniciar la nueva mano."
      });
    }
  });

  // SALAS PÚBLICAS
  socket.on("solicitarSalasPublicas", () => {
    socket.emit(
      "salasPublicasActualizadas",
      obtenerSalasPublicas()
    );
  });

  // CREAR SALA
  socket.on("crearSala", (datos, respuesta) => {
    try {
      const nickname = String(
        datos?.nickname || ""
      ).trim().slice(0, 20);

      const juego = String(
        datos?.juego || datos?.tipoJuego || ""
      ).toLowerCase();

      const privacidad = String(
        datos?.privacidad || "publica"
      ).toLowerCase();

      const jugadoresMaximos = Number(
        datos?.jugadoresMaximos || datos?.cantidadJugadores || 2
      );

      const puntos = Number(datos?.puntos || 15);

      if (!nickname) {
        return respuesta?.({
          error: "Ingrese un nombre de jugador."
        });
      }

      if (!["truco", "chinchon"].includes(juego)) {
        return respuesta?.({ error: "Juego no válido." });
      }

      if (!["publica", "privada"].includes(privacidad)) {
        return respuesta?.({ error: "Privacidad no válida." });
      }

      if (
        ![2, 4].includes(jugadoresMaximos) ||
        (juego === "truco" && jugadoresMaximos !== 2)
      ) {
        return respuesta?.({
          error: "Cantidad de jugadores no válida."
        });
      }

      if (![15, 30].includes(puntos)) {
        return respuesta?.({
          error: "La partida debe ser a 15 o 30 puntos."
        });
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
        flor: datos.flor === true || datos.flor === "si"
          ? "con"
          : "sin",
        modalidad: datos.modalidad || "normal",
        entrada: 0,
        torneo: Boolean(datos.torneo),
        estado: "Esperando jugadores",
        jugadores: [{
          id: socket.id,
          nickname
        }],
        marcador: [0, 0],
        mano: 0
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
      return respuesta?.({
        error: "No se pudo crear la sala."
      });
    }
  });

  // UNIRSE A SALA
  socket.on("unirseSala", (datos, respuesta) => {
    try {
      const codigo = String(
        datos?.codigo || ""
      ).trim().toUpperCase();

      const nickname = String(
        datos?.nickname || ""
      ).trim().slice(0, 20);

      if (!codigo || !nickname) {
        return respuesta?.({
          error: "Complete los datos para ingresar."
        });
      }

      const sala = salas.get(codigo);

      if (!sala) {
        return respuesta?.({
          error: "La sala no existe o ya fue cerrada."
        });
      }

      if (sala.jugadores.some(j => j.id === socket.id)) {
        return respuesta?.({ sala: datosSala(sala) });
      }

      if (sala.jugadores.length >= sala.jugadoresMaximos) {
        return respuesta?.({ error: "La sala está completa." });
      }

      abandonarSala(socket);

      sala.jugadores.push({
        id: socket.id,
        nickname
      });

      socket.join(codigo);

      if (sala.juego === "truco") {
        iniciarPartidaTruco(sala);
      }

      actualizarSala(sala);
      actualizarSalasPublicas();

      return respuesta?.({
        correcto: true,
        sala: datosSala(sala)
      });
    } catch (error) {
      console.error("Error ingresando a sala:", error);
      return respuesta?.({
        error: "No se pudo ingresar a la sala."
      });
    }
  });

  // SALIR DE SALA
  socket.on("salirSala", (datos, respuesta) => {
    const codigo = typeof datos === "string"
      ? datos
      : String(datos?.codigo || "");

    const salio = abandonarSala(socket);

    if (typeof respuesta === "function") {
      respuesta({
        correcto: true,
        codigo,
        mensaje: salio
          ? "Salió de la sala."
          : "Ya no estaba en la sala."
      });
    }
  });

  // DESCONECTAR
  socket.on("disconnect", () => {
    abandonarSala(socket);
    console.log("Jugador desconectado:", socket.id);
  });
});

// ======================================
// INICIO DEL SERVIDOR
// ======================================

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`LA MESA funcionando en puerto ${PORT}`);
});

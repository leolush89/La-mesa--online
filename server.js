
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
// CONEXIONES SOCKET.IO
// ======================================

io.on("connection", socket => {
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

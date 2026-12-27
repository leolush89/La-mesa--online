const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));
app.use(express.json());

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const supabaseAdmin =
  SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: {
          autoRefreshToken: false,
          persistSession: false
        }
      })
    : null;

// ======================================
// SEGURIDAD DEL PANEL DE ADMINISTRACIÓN
// ======================================

async function verificarAdministrador(req, res, next) {
  try {
    if (!supabaseAdmin) {
      return res.status(503).json({
        error: "El servidor no tiene configurada la conexión administrativa."
      });
    }

    const autorizacion = req.headers.authorization || "";
    const token = autorizacion.startsWith("Bearer ")
      ? autorizacion.slice(7)
      : null;

    if (!token) {
      return res.status(401).json({
        error: "Debe iniciar sesión."
      });
    }

    const { data: usuarioData, error: usuarioError } =
      await supabaseAdmin.auth.getUser(token);

    if (usuarioError || !usuarioData.user) {
      return res.status(401).json({
        error: "La sesión no es válida."
      });
    }

    const { data: administrador, error: adminError } =
      await supabaseAdmin
        .from("administradores")
        .select("usuario_id")
        .eq("usuario_id", usuarioData.user.id)
        .maybeSingle();

    if (adminError || !administrador) {
      return res.status(403).json({
        error: "No tiene permisos de administrador."
      });
    }

    req.usuarioAdmin = usuarioData.user;
    next();

  } catch (error) {
    console.error("Error de autorización:", error);
    return res.status(500).json({
      error: "No se pudo verificar la autorización."
    });
  }
}

// ======================================
// CONSULTAR VERIFICACIONES
// ======================================

app.get(
  "/api/admin/verificaciones",
  verificarAdministrador,
  async (req, res) => {
    try {
      const { data, error } = await supabaseAdmin
        .from("datos_personales")
        .select(
          "id, nombre_completo, dni, creado_en, estado_verificacion, identidad_verificada, verificado_en"
        )
        .order("creado_en", { ascending: false });

      if (error) throw error;

      res.json({
        ok: true,
        verificaciones: data
      });

    } catch (error) {
      console.error("Error consultando verificaciones:", error);
      res.status(500).json({
        error: "No se pudieron cargar las verificaciones."
      });
    }
  }
);

// ======================================
// APROBAR O RECHAZAR IDENTIDAD
// ======================================

app.post(
  "/api/admin/verificaciones/decidir",
  verificarAdministrador,
  async (req, res) => {
    try {
      const usuarioId = String(req.body.usuario_id || "");
      const estado = String(req.body.estado || "");

      if (!usuarioId || !["aprobada", "rechazada"].includes(estado)) {
        return res.status(400).json({
          error: "Los datos enviados no son válidos."
        });
      }

      const { data, error } = await supabaseAdmin
        .from("datos_personales")
        .update({
          estado_verificacion: estado,
          identidad_verificada: estado === "aprobada",
          verificado_en: new Date().toISOString()
        })
        .eq("id", usuarioId)
        .select("id, estado_verificacion, identidad_verificada")
        .single();

      if (error) throw error;

      res.json({
        ok: true,
        resultado: data
      });

    } catch (error) {
      console.error("Error actualizando verificación:", error);
      res.status(500).json({
        error: "No se pudo actualizar la verificación."
      });
    }
  }
);

// ======================================
// SALAS DE JUEGO
// ======================================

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

    if (!sala) {
      return respuesta({
        ok: false,
        mensaje: "La sala no existe."
      });
    }

    if (sala.jugadores.length >= sala.jugadoresMaximos) {
      return respuesta({
        ok: false,
        mensaje: "La sala está completa."
      });
    }

    if (sala.jugadores.some(j => j.id === socket.id)) {
      return respuesta({
        ok: false,
        mensaje: "Usted ya está en esta sala."
      });
    }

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

// ======================================
// FUNCIONES DE SALAS
// ======================================

function abandonarSala(socket, codigo) {
  const sala = salas.get(codigo);
  if (!sala) return;

  sala.jugadores = sala.jugadores.filter(
    j => j.id !== socket.id
  );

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

// ======================================
// INICIAR SERVIDOR
// ======================================

server.listen(process.env.PORT || 3000, () => {
  console.log("LA MESA está funcionando");

  if (!supabaseAdmin) {
    console.error("Faltan las variables privadas de Supabase.");
  } else {
    console.log("Conexión administrativa preparada.");
  }
});

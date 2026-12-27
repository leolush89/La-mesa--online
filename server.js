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

console.log("Conexión administrativa preparada.");

// ======================================
// AUTENTICACIÓN
// ======================================

async function obtenerUsuario(req, res, next) {
  try {
    const autorizacion = req.headers.authorization || "";

    if (!autorizacion.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "Debe iniciar sesión."
      });
    }

    const token = autorizacion.substring(7);

    const { data, error } =
      await supabaseAdmin.auth.getUser(token);

    if (error || !data.user) {
      return res.status(401).json({
        error: "Sesión inválida o vencida."
      });
    }

    req.usuario = data.user;
    next();

  } catch (error) {
    console.error("Error de autenticación:", error);

    return res.status(500).json({
      error: "Error al verificar la sesión."
    });
  }
}

// ======================================
// PROTECCIÓN DEL ADMINISTRADOR
// ======================================

async function verificarAdministrador(req, res, next) {
  try {
    const { data, error } = await supabaseAdmin
      .from("administradores")
      .select("usuario_id")
      .eq("usuario_id", req.usuario.id)
      .maybeSingle();

    if (error) {
      console.error("Error verificando administrador:", error);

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

    return res.status(500).json({
      error: "Error interno."
    });
  }
}

// ======================================
// GUARDAR DATOS PERSONALES
// ======================================

app.post(
  "/api/registro/datos-personales",
  obtenerUsuario,
  async (req, res) => {
    try {
      const nombre = String(
        req.body.nombre || ""
      ).trim();

      const dni = String(
        req.body.dni || ""
      ).replace(/\D/g, "");

      if (nombre.length < 3) {
        return res.status(400).json({
          error: "Ingrese nombre y apellido."
        });
      }

      if (dni.length < 7 || dni.length > 9) {
        return res.status(400).json({
          error: "El DNI no es válido."
        });
      }

      const { error } = await supabaseAdmin
        .from("datos_personales")
        .upsert({
          id: req.usuario.id,
          nombre_completo: nombre,
          dni: dni
        }, {
          onConflict: "id"
        });

      if (error) {
        console.error("Error guardando datos:", error);

        return res.status(400).json({
          error: "No se pudieron guardar los datos personales."
        });
      }

      return res.json({
        correcto: true,
        mensaje: "Datos personales guardados."
      });

    } catch (error) {
      console.error(error);

      return res.status(500).json({
        error: "Error interno al guardar los datos."
      });
    }
  }
);

// ======================================
// PANEL DE ADMINISTRACIÓN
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
          "id, nombre_completo, dni, creado_en, identidad_verificada, verificado_en, estado_verificacion"
        )
        .order("creado_en", {
          ascending: false
        });

      if (error) {
        console.error(error);

        return res.status(500).json({
          error: "No se pudieron cargar las verificaciones."
        });
      }

      res.json({
        verificaciones: data || []
      });

    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Error interno."
      });
    }
  }
);

// ======================================
// APROBAR O RECHAZAR IDENTIDAD
// ======================================

app.post(
  "/api/admin/verificaciones/decidir",
  obtenerUsuario,
  verificarAdministrador,
  async (req, res) => {
    try {
      const id = String(req.body.id || "");
      const estado = String(req.body.estado || "");

      if (!id) {
        return res.status(400).json({
          error: "Falta identificar al usuario."
        });
      }

      if (!["aprobada", "rechazada"].includes(estado)) {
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
        .select("id, estado_verificacion, identidad_verificada")
        .maybeSingle();

      if (error) {
        console.error(error);

        return res.status(500).json({
          error: "No se pudo actualizar la verificación."
        });
      }

      if (!data) {
        return res.status(404).json({
          error: "No se encontró el usuario."
        });
      }

      res.json({
        correcto: true,
        usuario: data
      });

    } catch (error) {
      console.error(error);

      res.status(500).json({
        error: "Error interno."
      });
    }
  }
);

// ======================================
// SALAS DE JUEGO
// ======================================

const salas = new Map();

function generarCodigo() {
  let codigo;

  do {
    codigo = crypto
      .randomBytes(4)
      .toString("hex")
      .toUpperCase()
      .slice(0, 8);
  } while (salas.has(codigo));

  return codigo;
}

function datosSala(sala) {
  return {
    codigo: sala.codigo,
    creador: sala.creador,
    juego: sala.juego,
    privacidad: sala.privacidad,
    jugadoresMaximos: sala.jugadoresMaximos,
    puntos: sala.puntos,
    flor: sala.flor,
    entrada: sala.entrada,
    torneo: sala.torneo,
    jugadores: sala.jugadores.map(j => ({
      nickname: j.nickname
    }))
  };
}

function obtenerSalasPublicas() {
  return Array.from(salas.values())
    .filter(sala => sala.privacidad === "publica")
    .map(sala => ({
      ...datosSala(sala),
      jugadores: sala.jugadores.length
    }));
}

function actualizarSalasPublicas() {
  io.emit("salasPublicas", obtenerSalasPublicas());
}

function actualizarSala(sala) {
  io.to(sala.codigo).emit(
    "actualizarSala",
    datosSala(sala)
  );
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

      actualizarSala(sala);
    }

    actualizarSalasPublicas();
    break;
  }
}

// ======================================
// CONEXIONES
// ======================================

io.on("connection", socket => {

  console.log("Jugador conectado:", socket.id);

  socket.emit(
    "salasPublicas",
    obtenerSalasPublicas()
  );

  // CREAR SALA

  socket.on("crearSala", (datos, respuesta) => {
    try {
      if (!datos || !datos.nickname) {
        return respuesta?.({
          error: "Debe iniciar sesión para crear una sala."
        });
      }

      const jugadoresMaximos = Number(
        datos.jugadoresMaximos || datos.jugadores || 2
      );

      if (![2, 4].includes(jugadoresMaximos)) {
        return respuesta?.({
          error: "Cantidad de jugadores no válida."
        });
      }

      if (!["truco", "chinchon"].includes(datos.juego)) {
        return respuesta?.({
          error: "Juego no válido."
        });
      }

      if (!["publica", "privada"].includes(datos.privacidad)) {
        return respuesta?.({
          error: "Tipo de sala no válido."
        });
      }

      if (![15, 30].includes(Number(datos.puntos))) {
        return respuesta?.({
          error: "Puntuación no válida."
        });
      }

      const codigo = generarCodigo();

      const sala = {
        codigo,
        creador: socket.id,
        juego: datos.juego,
        privacidad: datos.privacidad,
        jugadoresMaximos,
        puntos: Number(datos.puntos),
        flor: datos.flor === "sin" ? "sin" : "con",
        entrada: 0,
        torneo: Boolean(datos.torneo),
        jugadores: [{
          id: socket.id,
          nickname: String(datos.nickname).slice(0, 20)
        }]
      };

      salas.set(codigo, sala);

      socket.join(codigo);

      actualizarSalasPublicas();

      respuesta?.({
        correcto: true,
        sala: datosSala(sala)
      });

    } catch (error) {
      console.error("Error creando sala:", error);

      respuesta?.({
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
        return respuesta?.({
          sala: datosSala(sala)
        });
      }

      if (sala.jugadores.length >= sala.jugadoresMaximos) {
        return respuesta?.({
          error: "La sala está completa."
        });
      }

      abandonarSala(socket);

      sala.jugadores.push({
        id: socket.id,
        nickname
      });

      socket.join(codigo);

      actualizarSala(sala);
      actualizarSalasPublicas();

      respuesta?.({
        correcto: true,
        sala: datosSala(sala)
      });

    } catch (error) {
      console.error("Error ingresando a sala:", error);

      respuesta?.({
        error: "No se pudo ingresar a la sala."
      });
    }
  });

  // SALIR DE SALA

  socket.on("salirSala", codigo => {
    if (typeof codigo !== "string") return;

    abandonarSala(socket);
  });

  // DESCONECTARSE

  socket.on("disconnect", () => {
    abandonarSala(socket);

    console.log("Jugador desconectado:", socket.id);
  });

});

// ======================================
// INICIAR SERVIDOR
// ======================================

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`LA MESA funcionando en puerto ${PORT}`);
});

const express = require("express")
const { createServer } = require("http")
const { WebSocketServer } = require("ws")
const cors = require("cors")

const app = express()
const server = createServer(app)

// CORS для всех доменов
app.use(cors())
app.use(express.json())

// Главная страница для проверки
app.get("/", (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <title>Сигнальный сервер</title>
        <style>
          body {
            font-family: system-ui, -apple-system, sans-serif;
            display: flex;
            align-items: center;
            justify-content: center;
            min-height: 100vh;
            margin: 0;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white;
          }
          .container {
            text-align: center;
            padding: 2rem;
            background: rgba(255,255,255,0.1);
            border-radius: 1rem;
            backdrop-filter: blur(10px);
          }
          h1 { margin: 0 0 1rem 0; font-size: 2.5rem; }
          p { margin: 0.5rem 0; opacity: 0.9; }
          .status { 
            display: inline-block;
            padding: 0.5rem 1rem;
            background: #10b981;
            border-radius: 0.5rem;
            margin-top: 1rem;
            font-weight: bold;
          }
        </style>
      </head>
      <body>
        <div class="container">
          <h1>✅ Сигнальный сервер работает!</h1>
          <p>WebSocket сервер для видеоконференций</p>
          <div class="status">Статус: Онлайн</div>
          <p style="margin-top: 2rem; font-size: 0.9rem;">
            Активных комнат: ${rooms.size}<br>
            Подключенных клиентов: ${wss.clients.size}
          </p>
        </div>
      </body>
    </html>
  `)
})

// Health check для Render
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    rooms: rooms.size,
    clients: wss.clients.size,
    uptime: process.uptime(),
  })
})

// WebSocket сервер
const wss = new WebSocketServer({ server })

// Хранилище комнат и пользователей
const rooms = new Map()
const clients = new Map()

wss.on("connection", (ws) => {
  console.log("🔌 Новое подключение")

  let currentUserId = null
  let currentRoomId = null

  ws.on("message", (data) => {
    try {
      const message = JSON.parse(data.toString())
      console.log("📨 Получено сообщение:", message.type, "от", message.userId)

      switch (message.type) {
        case "join":
          handleJoin(ws, message)
          break
        case "offer":
        case "answer":
        case "ice-candidate":
          handleSignaling(message)
          break
        case "leave":
          handleLeave(message.userId, message.roomId)
          break
        default:
          console.log("⚠️ Неизвестный тип сообщения:", message.type)
      }
    } catch (error) {
      console.error("❌ Ошибка обработки сообщения:", error)
    }
  })

  ws.on("close", () => {
    console.log("🔌 Отключение:", currentUserId)
    if (currentUserId && currentRoomId) {
      handleLeave(currentUserId, currentRoomId)
    }
  })

  ws.on("error", (error) => {
    console.error("❌ WebSocket ошибка:", error)
  })

  function handleJoin(ws, message) {
    const { roomId, userId, userName } = message

    currentUserId = userId
    currentRoomId = roomId

    // Сохраняем клиента
    clients.set(userId, { ws, userName, roomId })

    // Создаем комнату если не существует
    if (!rooms.has(roomId)) {
      rooms.set(roomId, new Set())
      console.log("🏠 Создана комната:", roomId)
    }

    const room = rooms.get(roomId)
    const existingUsers = Array.from(room).map((id) => {
      const client = clients.get(id)
      return { userId: id, userName: client?.userName }
    })

    // Добавляем пользователя в комнату
    room.add(userId)
    console.log(`👤 ${userName} (${userId}) присоединился к комнате ${roomId}`)

    // Отправляем новому пользователю список существующих
    ws.send(
      JSON.stringify({
        type: "existing-users",
        users: existingUsers,
      }),
    )

    // Уведомляем остальных о новом пользователе
    broadcastToRoom(
      roomId,
      {
        type: "user-joined",
        userId,
        userName,
      },
      userId,
    )
  }

  function handleSignaling(message) {
    const { targetId } = message
    const targetClient = clients.get(targetId)

    if (targetClient && targetClient.ws.readyState === 1) {
      targetClient.ws.send(JSON.stringify(message))
      console.log(`📡 Переслано ${message.type} от ${message.userId} к ${targetId}`)
    } else {
      console.log(`⚠️ Клиент ${targetId} не найден или отключен`)
    }
  }

  function handleLeave(userId, roomId) {
    const client = clients.get(userId)
    if (!client) return

    const userName = client.userName

    // Удаляем из комнаты
    const room = rooms.get(roomId)
    if (room) {
      room.delete(userId)
      console.log(`👋 ${userName} (${userId}) покинул комнату ${roomId}`)

      // Если комната пуста - удаляем её
      if (room.size === 0) {
        rooms.delete(roomId)
        console.log(`🗑️ Комната ${roomId} удалена (пустая)`)
      } else {
        // Уведомляем остальных
        broadcastToRoom(roomId, {
          type: "user-left",
          userId,
        })
      }
    }

    // Удаляем клиента
    clients.delete(userId)
  }

  function broadcastToRoom(roomId, message, excludeUserId = null) {
    const room = rooms.get(roomId)
    if (!room) return

    room.forEach((userId) => {
      if (userId !== excludeUserId) {
        const client = clients.get(userId)
        if (client && client.ws.readyState === 1) {
          client.ws.send(JSON.stringify(message))
        }
      }
    })
  }
})

const PORT = process.env.PORT || 3000
server.listen(PORT, () => {
  console.log(`🚀 Сигнальный сервер запущен на порту ${PORT}`)
  console.log(`📡 WebSocket доступен на ws://localhost:${PORT}`)
})

// Graceful shutdown
process.on("SIGTERM", () => {
  console.log("⚠️ Получен SIGTERM, закрываем сервер...")
  server.close(() => {
    console.log("✅ Сервер закрыт")
    process.exit(0)
  })
})

"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { WebSocket, WebSocketServer } = require("ws");

const WORLD_W = 1440;
const WORLD_H = 900;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function createGameServer(options = {}) {
  const port = options.port ?? (Number(process.env.PORT) || 8080);
  const host = options.host ?? "0.0.0.0";
  const htmlPath = options.htmlPath ?? path.join(__dirname, "index.html");
  const rooms = new Map();

  const server = http.createServer((request, response) => {
    if (request.method !== "GET" || !["/", "/index.html"].includes(new URL(request.url, "http://localhost").pathname)) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Не найдено");
      return;
    }
    fs.readFile(htmlPath, (error, content) => {
      if (error) {
        console.error("Не удалось прочитать index.html:", error);
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Не удалось загрузить игру");
        return;
      }
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      });
      response.end(content);
    });
  });

  const wss = new WebSocketServer({ server, maxPayload: 65536 });

function send(socket, message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function sendError(socket, message) {
  send(socket, { type: "error", message });
}

function createCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function detach(socket, notify = true) {
  const room = socket.room;
  if (!room) return;
  if (socket.role === "host") {
    rooms.delete(room.code);
    if (notify) send(room.guest, { type: "room-closed", message: "Создатель комнаты отключился." });
    if (room.guest) {
      room.guest.room = null;
      room.guest.role = null;
    }
  } else if (socket.role === "guest") {
    room.guest = null;
    if (notify) send(room.host, { type: "peer-left" });
  }
  socket.room = null;
  socket.role = null;
}

wss.on("connection", socket => {
  socket.on("message", data => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (error) {
      sendError(socket, "Не удалось прочитать сообщение.");
      return;
    }
    if (!message || typeof message.type !== "string") {
      sendError(socket, "Неверный формат сообщения.");
      return;
    }

    if (message.type === "create-room") {
      if (socket.room) {
        sendError(socket, "Сначала выйди из текущей комнаты.");
        return;
      }
      const room = { code: createCode(), host: socket, guest: null, started: false };
      rooms.set(room.code, room);
      socket.room = room;
      socket.role = "host";
      send(socket, { type: "room-created", code: room.code, role: "host" });
      return;
    }

    if (message.type === "join-room") {
      if (socket.room) {
        sendError(socket, "Сначала выйди из текущей комнаты.");
        return;
      }
      const code = typeof message.code === "string" ? message.code.trim().toUpperCase() : "";
      const room = rooms.get(code);
      if (!room) {
        sendError(socket, "Комната не найдена. Проверь код и попробуй ещё раз.");
        return;
      }
      if (room.guest) {
        sendError(socket, "В этой комнате уже есть два игрока.");
        return;
      }
      room.guest = socket;
      socket.room = room;
      socket.role = "guest";
      send(socket, { type: "room-joined", code: room.code, role: "guest", started: room.started });
      send(room.host, { type: "peer-joined" });
      if (room.started) send(socket, { type: "game-started" });
      return;
    }

    const room = socket.room;
    if (message.type === "leave-room") {
      detach(socket);
      send(socket, { type: "left-room" });
      return;
    }
    if (!room) {
      sendError(socket, "Сначала создай комнату или присоединись к ней.");
      return;
    }
    if (message.type === "start-game") {
      if (socket.role !== "host") {
        sendError(socket, "Начать игру может только создатель комнаты.");
        return;
      }
      if (!room.guest) {
        sendError(socket, "Дождись второго игрока.");
        return;
      }
      room.started = true;
      send(room.guest, { type: "game-started" });
      return;
    }
    if (message.type === "input") {
      if (socket.role !== "guest" || !room.host) {
        sendError(socket, "Управление игрока недоступно.");
        return;
      }
      const input = message.input;
      if (!input || typeof input !== "object") {
        sendError(socket, "Неверный формат управления.");
        return;
      }
      const bounded = value => Number.isFinite(value) ? Math.max(0, Math.min(WORLD_W, value)) : WORLD_W / 2;
      send(room.host, {
        type: "peer-input",
        input: {
          up: input.up === true,
          down: input.down === true,
          left: input.left === true,
          right: input.right === true,
          fire: input.fire === true,
          aimX: bounded(input.aimX),
          aimY: Number.isFinite(input.aimY) ? Math.max(0, Math.min(WORLD_H, input.aimY)) : WORLD_H / 2
        }
      });
      return;
    }
    if (message.type === "snapshot") {
      if (socket.role !== "host" || !room.guest || !room.started) return;
      if (!message.state || typeof message.state !== "object") {
        sendError(socket, "Неверный формат состояния игры.");
        return;
      }
      send(room.guest, { type: "snapshot", state: message.state });
      return;
    }
    sendError(socket, "Неизвестный тип сообщения.");
  });

  socket.on("close", () => detach(socket));
  socket.on("error", error => console.error("Ошибка WebSocket:", error.message));
  });

  function listen() {
    return new Promise((resolve, reject) => {
      const onError = error => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve(server.address());
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });
  }

  function close() {
    for (const client of wss.clients) client.close(1001, "Сервер завершает работу");
    return new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }

  return { server, wss, listen, close };
}

module.exports = { createGameServer };

if (require.main === module) {
  const gameServer = createGameServer();
  gameServer.listen().then(address => {
    console.log(`Стальной рубеж запущен: http://localhost:${address.port}`);
    console.log("Для игры по сети оба игрока должны открыть этот адрес на доступном сервере.");
  }).catch(error => {
    console.error("Не удалось запустить игровой сервер:", error);
    process.exitCode = 1;
  });
}

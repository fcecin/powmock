const WebSocket = require('ws');

const PORT = 8080;
const wss = new WebSocket.Server({ port: PORT });
const clients = new Set();

console.log(`[Server] WebSocket mock server started on port ${PORT}`);

wss.on('connection', (ws) => {
    clients.add(ws);
    console.log('[Server] A client has connected. Total clients:', clients.size);
    ws.on('message', (message) => {
        const messageString = message.toString();
        console.log('[Server] Received message:', messageString);
        for (const client of clients) {
            if (client.readyState === WebSocket.OPEN) {
                client.send(messageString);
            }
        }
    });
    ws.on('close', () => {
        clients.delete(ws);
        console.log('[Server] A client has disconnected. Total clients:', clients.size);
    });
    ws.on('error', (error) => {
        console.error('[Server] A client connection experienced an error:', error);
    });
});

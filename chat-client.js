const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const START_PORT = 3000;
const DISTRIBUTOR_URL = 'ws://localhost:8080';

let distributorSocket = null;
let browserSocket = null;
let port = START_PORT;

let balances = new Map();
let history = [];

function connectToDistributor() {
    console.log(`[Client] Attempting to connect to mock server at ${DISTRIBUTOR_URL}...`);
    const ws = new WebSocket(DISTRIBUTOR_URL);

    ws.on('open', () => {
        console.log('[Client] Successfully connected to the mock server.');
        distributorSocket = ws;
        logToBrowser('System: Connected to mock network.');
    });

    ws.on('message', (message) => {
        const messageString = message.toString();
        if (browserSocket && browserSocket.readyState === WebSocket.OPEN) {
            try {
                const powMessage = JSON.parse(messageString);
                if (powMessage && typeof powMessage === 'object') {
                    processPowMessage(powMessage);
                } else {
                    browserSocket.send(messageString);
                }
            } catch (error) {
                browserSocket.send(messageString);
            }
        }
    });

    ws.on('close', () => {
        console.log('[Client] Disconnected from mock server. Retrying in 3 seconds...');
        distributorSocket = null;
        logToBrowser('System: Disconnected from mock network. Retrying...');
        setTimeout(connectToDistributor, 3000);
    });

    ws.on('error', (err) => console.error('[Client] Server socket error:', err.message));
}

function processPowMessage(newMessage) {
    if (!newMessage.ts || !newMessage.spk || !newMessage.pow) {
        logToBrowser(`System: Received invalid PoW message, missing required fields.`);
        return;
    }

    if (history.some(msg => msg.ts === newMessage.ts && msg.pow === newMessage.pow)) {
        logToBrowser(`System: Ignoring duplicate PoW message.`);
        return;
    }

    logToBrowser(`System: Received POW:\n${JSON.stringify(newMessage, null, 2)}`);

    const insertionIndex = history.findIndex(msg => 
        newMessage.ts < msg.ts || (newMessage.ts === msg.ts && newMessage.pow < msg.pow)
    );

    if (insertionIndex === -1) {
        history.push(newMessage);
        applyTransaction(newMessage);
        logToBrowser(`System: Newest message applied.`);
    } else {
        logToBrowser(`System: Older message received. Reorganizing history...`);

        const messagesToReplay = history.splice(insertionIndex);

        logToBrowser(`System: Rewinding ${messagesToReplay.length} transaction(s).`);
        for (let i = messagesToReplay.length - 1; i >= 0; i--) {
            rewindTransaction(messagesToReplay[i]);
        }

        const messagesToAdd = [newMessage, ...messagesToReplay];

        messagesToAdd.sort((a, b) => {
            if (a.ts !== b.ts) return a.ts - b.ts;
            return parseInt(a.pow, 10) - parseInt(b.pow, 10);
        });

        logToBrowser(`System: Re-applying ${messagesToAdd.length} transaction(s) in new order.`);
        messagesToAdd.forEach(msg => {
            history.push(msg);
            applyTransaction(msg);
        });

        logToBrowser(`System: History reorganization complete.`);
    }
}

function applyTransaction(msg) {
    const { spk, pow, rpk, amt } = msg;
    const powAmount = parseInt(pow, 10);

    balances.set(spk, (balances.get(spk) || 0) + powAmount);

    if (rpk && amt) {
        if ((balances.get(spk) || 0) >= amt) {
            balances.set(spk, balances.get(spk) - amt);
            balances.set(rpk, (balances.get(rpk) || 0) + amt);
        }
    }
}

function rewindTransaction(msg) {
    const { spk, pow, rpk, amt } = msg;
    const powAmount = parseInt(pow, 10);

    if (rpk && amt) {
       if ((balances.get(spk) || 0) + amt >= powAmount) {
            balances.set(rpk, (balances.get(rpk) || 0) - amt);
            balances.set(spk, balances.get(spk) + amt);
       }
    }

    balances.set(spk, (balances.get(spk) || 0) - powAmount);
}


function handleCommand(commandString) {
    const command = commandString.split(' ')[0];

    switch (command) {
        case '/help':
             logToBrowser("Available commands:");
             logToBrowser("  Mine a PoW message (and optionally pay AMT to RPK)");
             logToBrowser("    /mine <\"now\"|timestamp> <difficulty> [<rpk>] [<amt>]");
             logToBrowser("  Show current balances:");
             logToBrowser("    /bal");
             logToBrowser("  Show PoW message history:");
             logToBrowser("    /his");
             break;
        case '/mine':
            parseMineCommand(commandString);
            break;
        case '/bal':
            let balanceOutput = 'System: Current Balances:\n';
            if (balances.size === 0) {
                balanceOutput += '  (empty)';
            } else {
                for (const [key, value] of balances.entries()) {
                    balanceOutput += `  - ${key}: ${value}\n`;
                }
            }
            logToBrowser(balanceOutput);
            break;
        case '/his':
            let historyOutput = `System: Current History (${history.length} entries):\n`;
            if (history.length === 0) {
                historyOutput += '  (empty)';
            } else {
                history.forEach((msg, i) => {
                    historyOutput += `  [${i}] ts:${msg.ts}, spk:${msg.spk}, pow:${msg.pow}\n`;
                });
            }
            logToBrowser(historyOutput);
            break;
        default:
            logToBrowser(`System: invalid command: ${command}`);
            break;
    }
}

function parseMineCommand(commandString) {
    const mineRegex = /^\/mine\s+(now|\d+)\s+(\d+)(?:\s+(?:"([^"]*)"|([^\s"]+)))?(?:\s+(\d+))?\s*$/;
    const match = commandString.match(mineRegex);

    if (!match) {
        logToBrowser('System: Invalid syntax for /mine. Usage: /mine <"now"|timestamp> <difficulty> [<rpk>] [<amt>]');
        return;
    }

    const tsArg = match[1];
    const difficulty = parseInt(match[2], 10);
    const rpk = match[3] || match[4];
    const amt = match[5] ? parseInt(match[5], 10) : undefined;

    if (difficulty <= 0) {
        logToBrowser('System: Error - difficulty must be a positive integer.');
        return;
    }
    if (amt !== undefined && amt <= 0) {
        logToBrowser('System: Error - amt must be a positive integer.');
        return;
    }

    const timestamp = (tsArg === 'now') ? Date.now() : parseInt(tsArg, 10);
    if (isNaN(timestamp)) {
        logToBrowser('System: Error - provided timestamp is not a valid number.');
        return;
    }

    const powMessage = {
        spk: port.toString(),
        pow: difficulty.toString(),
        ts: timestamp
    };
    if (rpk !== undefined) powMessage.rpk = rpk;
    if (amt !== undefined) powMessage.amt = amt;

    const messageJson = JSON.stringify(powMessage);
    logToBrowser(`System: Created and sending PoWMessage:\n${JSON.stringify(powMessage, null, 2)}`);

    if (distributorSocket && distributorSocket.readyState === WebSocket.OPEN) {
        distributorSocket.send(messageJson);
    } else {
        logToBrowser('System: Message not sent. Server is offline.');
    }
}


const server = http.createServer((req, res) => {
    if (req.url === '/') {
        fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
            if (err) {
                res.writeHead(500);
                res.end('Error loading index.html');
                return;
            }
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(data);
        });
    } else {
        res.writeHead(404);
        res.end('Not Found');
    }
});

const wss = new WebSocket.Server({ server });

wss.on('error', (err) => {
    console.log(`[Client] WebSocketServer error: ${err.message}.`);
});

wss.on('connection', (ws) => {
    console.log('[Client] Browser UI has connected.');
    browserSocket = ws;

    browserSocket.on('message', (message) => {
        const messageString = message.toString();

        if (messageString.startsWith('/')) {
            handleCommand(messageString);
        } else {
            logToBrowser(`You: ${messageString}`);
            if (distributorSocket && distributorSocket.readyState === WebSocket.OPEN) {
                const taggedMessage = `${port}: ${messageString}`;
                distributorSocket.send(taggedMessage);
            } else {
                logToBrowser('System: Message not sent. Server is offline.');
            }
        }
    });

    browserSocket.on('close', () => {
        console.log('[Client] Browser UI has disconnected.');
        browserSocket = null;
    });
});

function logToBrowser(message) {
    if (browserSocket && browserSocket.readyState === WebSocket.OPEN) {
        browserSocket.send(message);
    }
}

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        port++;
        console.log(`[Client] Address in use, retrying on port ${port}`);
        setTimeout(() => server.listen(port), 250);
    } else {
        console.error('[Client] An unexpected startup error occurred:', err);
        process.exit(1);
    }
});

server.on('listening', () => {
    console.log(`[Client] Web interface is running at http://localhost:${port}`);
    console.log('[Client] Open this address in a browser to start chatting.');
    connectToDistributor();
});

server.listen(port);

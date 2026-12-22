const fs = require('fs');
const mysql = require('mysql2');

let heartbeatInterval = null;
let heartbeatFailures = 0;
const MAX_HEARTBEAT_FAILURES = 1;
const HEARTBEAT_INTERVAL_MS = 3000;

let dba = null;

// Load DB config
try {
  dba = fs.readFileSync('btraderdbconf');
} catch {
  console.log('database config file `btraderdbconf` NOT Found.');
}

try {
  dba = JSON.parse(dba);
} catch {
  console.log('Error parsing `btraderdbconf` file');
}

let con = null;
let reconnectTimer = null;

// The cell stores the object returned by getConnection() once.  Keep that
// object stable and forward every property access to the current connection,
// so a heartbeat reconnect is transparent to existing callers.
const connectionFacade = new Proxy({}, {
  get(_target, prop) {
    if (!con) return undefined;
    const value = con[prop];
    return typeof value === 'function' ? value.bind(con) : value;
  },
  set(_target, prop, value) {
    if (!con) return false;
    con[prop] = value;
    return true;
  }
});

function startHeartbeat(connection) {
  console.log(`💔 Heartbeat Pulse`);
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
  }

  heartbeatInterval = setInterval(() => {
    if (!connection || !connection.threadId) {
      console.log('⚠️HeartBeat: No connection ');
      return;
    }

    // Use ping or simple query
    connection.query('SELECT 1', (err) => {
      if (err) {
        heartbeatFailures++;
        console.log(`💔 Heartbeat failed (${heartbeatFailures}/${MAX_HEARTBEAT_FAILURES}):`, err.code);

        if (heartbeatFailures >= MAX_HEARTBEAT_FAILURES) {
          console.log('🔄 Multiple failures - reconnecting...');
          heartbeatFailures = 0;
          createConnection();
        }
      }
      else {
        heartbeatFailures = 0;
        //console.log('💓 Heartbeat OK');
      }
    });
  }, HEARTBEAT_INTERVAL_MS); // Every 3 seconds

  if (heartbeatInterval.unref) heartbeatInterval.unref();
}

function scheduleReconnect(delay = 2000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    createConnection();
  }, delay);
  if (reconnectTimer.unref) reconnectTimer.unref();
}

function createConnection() {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }

  if (con) {
    const oldConnection = con;
    con = null;
    try {
      oldConnection.removeAllListeners('error');
      oldConnection.destroy();
    } catch (err) {
      console.log('connection.destroy():: failed', err.message);
    }
  }

  const connection = mysql.createConnection({
    host: "127.0.0.1",
    user: dba.user,
    password: dba.pass,
    database: "btrader",
    dateStrings: "date",
    multipleStatements: true,
    supportBigNumbers: true
  });

  con = connection;
  connection.connect((err) => {
    if (err) {
      console.error('Error connecting to BTrader database:', err);
      if (con === connection) scheduleReconnect();
      return;
    }
    console.log('Connected to BTrader database');
    heartbeatFailures = 0;
    startHeartbeat(connection);
  });

  connection.on('error', (err) => {
    console.error('BORG:BTrader MySQL Error:', err);

    if (err.fatal ||
        err.code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR' ||
        err.code === 'ECONNRESET') {

      console.log('Reconnecting after fatal error...');
      if (con !== connection) return;
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }
      con = null;
      try {
        connection.removeAllListeners('error');
        connection.destroy();
      } catch (e) {
        console.log('connection.destroy():: failed', e.message);
      }
      scheduleReconnect(1000);
    }
  });

  return connection;
}

con = createConnection();

module.exports = {
  getConnection: () => connectionFacade
};

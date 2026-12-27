/* Minimal zero-dependency IndexedDB storage for SevaAngan offline-first sync */
(function (global) {
  'use strict';

  var DB_NAME = 'sevaangan-idb-v1';
  var DB_VERSION = 1;
  var dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB not supported'));
        return;
      }
      var req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains('state')) {
          db.createObjectStore('state', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('outbox')) {
          var os = db.createObjectStore('outbox', { keyPath: 'clientMutationId' });
          os.createIndex('clientTs', 'clientTs', { unique: false });
        }
      };
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        reject(req.error || new Error('Failed to open IndexedDB'));
      };
    });
    return dbPromise;
  }

  function idbGet(storeName, key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, 'readonly');
        var req = tx.objectStore(storeName).get(key);
        req.onsuccess = function () {
          resolve(req.result ? req.result.value : null);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    });
  }

  function idbPut(storeName, record) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, 'readwrite');
        var req = tx.objectStore(storeName).put(record);
        req.onsuccess = function () {
          resolve(true);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    });
  }

  function idbDelete(storeName, key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, 'readwrite');
        var req = tx.objectStore(storeName).delete(key);
        req.onsuccess = function () {
          resolve(true);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    });
  }

  function idbGetAll(storeName) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, 'readonly');
        var req = tx.objectStore(storeName).getAll();
        req.onsuccess = function () {
          resolve(req.result || []);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    });
  }

  function idbClear(storeName) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, 'readwrite');
        var req = tx.objectStore(storeName).clear();
        req.onsuccess = function () {
          resolve(true);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    });
  }

  global.SevaIDB = {
    getState: function (key) {
      return idbGet('state', key).catch(function () {
        return null;
      });
    },
    setState: function (key, value) {
      return idbPut('state', { key: key, value: value }).catch(function () {
        return false;
      });
    },
    enqueue: function (mutation) {
      return idbPut('outbox', mutation);
    },
    getOutbox: function () {
      return idbGetAll('outbox').then(function (rows) {
        return rows.sort(function (a, b) {
          return (a.clientTs || 0) - (b.clientTs || 0);
        });
      });
    },
    removeOutbox: function (clientMutationId) {
      return idbDelete('outbox', clientMutationId);
    },
    clearAll: function () {
      return Promise.all([idbClear('state'), idbClear('outbox')]);
    },
  };
})(window);

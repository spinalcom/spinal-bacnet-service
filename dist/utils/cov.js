"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SpinalCov = void 0;
const bacstack_1 = __importDefault(require("bacstack"));
const BacnetUtilities_1 = __importDefault(require("./BacnetUtilities"));
const constants_1 = require("./constants");
const stream_1 = require("stream");
const debug_logs_1 = require("./debug_logs");
class SpinalCov extends stream_1.EventEmitter {
    constructor() {
        var _a;
        super();
        this.monitoredToSocketMap = new Map();
        this.monitoredSubscriptions = new Map();
        this.sockets = new Set(); // Set : l'ancien tableau grossissait à chaque message reçu
        this.renewalTimers = new Map();
        // Identifiant de processus abonné : DOIT être un entier non signé (la chaîne envoyée auparavant était encodée 0)
        this.subscriberProcessId = (process.pid * 7919 + Date.now()) % 0xfffffff;
        // Durée de vie des abonnements (s). 0 = illimité (déconseillé : refusé par certains automates, perdu au redémarrage)
        this.covLifetime = Math.max(0, Number((_a = process.env.BACNET_COV_LIFETIME) !== null && _a !== void 0 ? _a : 300) || 0);
        this._listenEventMessage();
        this._listenClientReset();
    }
    static getInstance() {
        if (!this.instance) {
            this.instance = new SpinalCov();
        }
        return this.instance;
    }
    _listenEventMessage() {
        this.on("message", (_a) => __awaiter(this, [_a], void 0, function* ({ data, ipc, socket }) {
            if (!this.ipc)
                this.ipc = ipc;
            this.sockets.add(socket); // Store the socket for later use
            switch (data.eventName) {
                case constants_1.COV_EVENTS_NAMES.subscribe:
                    yield this._subscribeToList(data.data, socket);
                    break;
                case constants_1.COV_EVENTS_NAMES.unsubscribe:
                    yield this._unsubscribeFromList(data.data, socket);
                    break;
                // case COV_EVENTS_NAMES.subscribed:
                //     printDebugLog("[COV] - Subscribed to", result.key);
                //     break;
                // case COV_EVENTS_NAMES.error:
                //     console.error(`[COV] - Failed  due to", "${result.error?.message}"`);
                //     break;
                // case COV_EVENTS_NAMES.changed:
                //     printDebugLog("[COV] - Change detected for", result.key, "with data:", result.data);
                //     break;
            }
        }));
    }
    _subscribeToList(data, socket) {
        return __awaiter(this, void 0, void 0, function* () {
            for (const d of data) {
                yield this._subscribe(d, socket);
            }
        });
    }
    _unsubscribeFromList(data, socket) {
        return __awaiter(this, void 0, void 0, function* () {
            for (const d of data) {
                yield this._unsubscribe(d, socket);
            }
        });
    }
    _subscribe(data, socket) {
        return __awaiter(this, void 0, void 0, function* () {
            const client = BacnetUtilities_1.default.getClient();
            this._listenChangeEvent(client);
            const key = `${data.ip}_${data.object.type}_${data.object.instance}`;
            this._addSocketToMonitoredKey(key, socket); // add the socket to the monitored key map so that we can send events to it later
            this.monitoredSubscriptions.set(key, data);
            return this._sendSubscribeRequestToBacnet(client, data.ip, data.object)
                .then(() => {
                this._scheduleRenewal(key);
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.subscribed, operation: "subscribe" }, socket); // Notify the client that subscription was successful
            })
                .catch((error) => {
                // If subscription fails, prevent the socket from receiving further events
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.error, operation: "subscribe", error: { message: error.message } }, socket);
            });
        });
    }
    _addSocketToMonitoredKey(key, socket) {
        if (!this.monitoredToSocketMap.has(key)) {
            this.monitoredToSocketMap.set(key, []);
        }
        // un organ qui se réabonne (redémarrage de la supervision) n'est enregistré qu'une fois : sinon notifications en double
        const sockets = this.monitoredToSocketMap.get(key);
        if (socket && !sockets.includes(socket))
            sockets.push(socket);
    }
    _unsubscribe(data, socket) {
        return __awaiter(this, void 0, void 0, function* () {
            const key = `${data.ip}_${data.object.type}_${data.object.instance}`;
            this._removeSocketFromMonitoredKey(key, socket);
            // d'autres organs suivent encore ce point : l'abonnement auprès de l'automate reste (et son renouvellement)
            if (this.monitoredToSocketMap.has(key)) {
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.unsubscribed, operation: "unsubscribe" }, socket);
                return;
            }
            this._forgetSubscription(key);
            return this._sendSubscribeRequestToBacnet(BacnetUtilities_1.default.getClient(), data.ip, data.object, true)
                .then(() => {
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.unsubscribed, operation: "unsubscribe" }, socket);
            })
                .catch((error) => {
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.error, operation: "unsubscribe", error: { message: error.message } }, socket);
            });
        });
    }
    /** plus aucun organ ne suit ce point : ni renouvellement, ni réabonnement après une réinitialisation du client */
    _forgetSubscription(key) {
        this.monitoredSubscriptions.delete(key);
        const t = this.renewalTimers.get(key);
        if (t)
            clearTimeout(t);
        this.renewalTimers.delete(key);
    }
    /**
     * Organ déconnecté du service : retiré de tous ses points. Ceux qu'il était seul à suivre sont annulés
     * auprès des automates (au mieux : l'abonnement expire de toute façon avec sa durée de vie).
     */
    removeSocket(socket) {
        return __awaiter(this, void 0, void 0, function* () {
            this.sockets.delete(socket);
            const orphans = [];
            for (const [key, sockets] of Array.from(this.monitoredToSocketMap.entries())) {
                if (!sockets.includes(socket))
                    continue;
                this._removeSocketFromMonitoredKey(key, socket);
                if (!this.monitoredToSocketMap.has(key))
                    orphans.push(key);
            }
            for (const key of orphans) {
                const subscription = this.monitoredSubscriptions.get(key);
                this._forgetSubscription(key);
                if (!subscription)
                    continue;
                try {
                    yield this._sendSubscribeRequestToBacnet(BacnetUtilities_1.default.getClient(), subscription.ip, subscription.object, true);
                }
                catch (error) {
                    (0, debug_logs_1.printDebugLog)(`[COV] - unable to cancel ${key} after client disconnection`, error.message);
                }
            }
        });
    }
    /**
     * Arrêt du service : annule tous les abonnements auprès des automates (sinon ils continuent de notifier
     * un programme arrêté jusqu'à leur expiration). Rend la main au bout de `timeoutMs` au plus : pm2 tue le
     * processus peu après son signal, et un automate muet ne doit pas retarder les autres.
     */
    cancelAll() {
        return __awaiter(this, arguments, void 0, function* (timeoutMs = 1000, concurrency = 32) {
            const pending = Array.from(this.monitoredSubscriptions.entries());
            const total = pending.length;
            if (total === 0)
                return { total, cancelled: 0 };
            for (const [key] of pending)
                this._forgetSubscription(key);
            this.monitoredToSocketMap.clear();
            let cancelled = 0;
            let expired = false;
            const worker = () => __awaiter(this, void 0, void 0, function* () {
                while (pending.length > 0 && !expired) {
                    const [key, subscription] = pending.shift();
                    try {
                        yield this._sendSubscribeRequestToBacnet(BacnetUtilities_1.default.getClient(), subscription.ip, subscription.object, true);
                        cancelled++;
                    }
                    catch (error) {
                        (0, debug_logs_1.printDebugLog)(`[COV] - unable to cancel ${key} at shutdown`, error.message);
                    }
                }
            });
            let timer;
            const deadline = new Promise((resolve) => {
                timer = setTimeout(() => {
                    expired = true;
                    resolve();
                }, timeoutMs);
            });
            yield Promise.race([Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker)), deadline]);
            if (timer)
                clearTimeout(timer);
            return { total, cancelled };
        });
    }
    _removeSocketFromMonitoredKey(key, socket) {
        const sockets = this.monitoredToSocketMap.get(key);
        if (!sockets || sockets.length === 0)
            return;
        if (!socket) {
            this.monitoredToSocketMap.delete(key);
            return;
        }
        const filtered = sockets.filter((s) => s !== socket);
        if (filtered.length === 0)
            this.monitoredToSocketMap.delete(key);
        else
            this.monitoredToSocketMap.set(key, filtered);
    }
    _listenClientReset() {
        BacnetUtilities_1.default.on(constants_1.CLIENT_RESET_EVENT, () => __awaiter(this, void 0, void 0, function* () {
            yield this._resubscribeToCovItems();
        }));
    }
    _resubscribeToCovItems() {
        return __awaiter(this, void 0, void 0, function* () {
            const subscriptions = Array.from(this.monitoredSubscriptions.entries());
            if (subscriptions.length === 0)
                return;
            const client = BacnetUtilities_1.default.getClient();
            this._listenChangeEvent(client);
            for (const [key, subscription] of subscriptions) {
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.renewalStart, operation: "renewal" });
                try {
                    yield this._sendSubscribeRequestToBacnet(client, subscription.ip, subscription.object);
                    this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.subscribed, operation: "renewal" });
                }
                catch (error) {
                    this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.error, operation: "renewal", error: { message: error.message } });
                }
            }
        });
    }
    /** Renouvelle l'abonnement à 80 % de sa durée de vie (sinon l'automate cesse de notifier) */
    _scheduleRenewal(key) {
        var _a;
        if (!this.covLifetime)
            return;
        const previous = this.renewalTimers.get(key);
        if (previous)
            clearTimeout(previous);
        const timer = setTimeout(() => __awaiter(this, void 0, void 0, function* () {
            const subscription = this.monitoredSubscriptions.get(key);
            if (!subscription || !this.monitoredToSocketMap.has(key))
                return;
            this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.renewalStart, operation: "renewal" });
            try {
                yield this._sendSubscribeRequestToBacnet(BacnetUtilities_1.default.getClient(), subscription.ip, subscription.object);
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.subscribed, operation: "renewal" });
            }
            catch (error) {
                this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.error, operation: "renewal", error: { message: error.message } });
            }
            this._scheduleRenewal(key);
        }), this.covLifetime * 800);
        (_a = timer.unref) === null || _a === void 0 ? void 0 : _a.call(timer);
        this.renewalTimers.set(key, timer);
    }
    _sendSubscribeRequestToBacnet(client, ip, object, cancel = false) {
        return new Promise((resolve, reject) => {
            try {
                const subscribe_id = `${ip}_${object.type}_${object.instance}`;
                client.subscribeCOV(ip, object, this.subscriberProcessId, cancel, false, cancel ? 0 : this.covLifetime, (err, value) => {
                    if (err)
                        return reject(err);
                    resolve(subscribe_id);
                });
            }
            catch (error) {
                return reject(error);
            }
        });
    }
    _listenChangeEvent(client) {
        if (client.listenerCount("covNotifyUnconfirmed") > 0)
            return; // already listening
        // La clé d'abonnement est "<ip>_<type>_<instance>" : il faut la reconstruire depuis l'objet notifié.
        // Auparavant la clé était l'IP seule, qui ne correspond à aucune entrée de monitoredToSocketMap :
        // les changements COV n'étaient jamais transmis à l'organ.
        const forward = (data) => {
            var _a;
            const object = (_a = data === null || data === void 0 ? void 0 : data.request) === null || _a === void 0 ? void 0 : _a.monitoredObjectId;
            if (!object)
                return;
            const key = `${data.address}_${object.type}_${object.instance}`;
            this._sendEvent({ key, eventName: constants_1.COV_EVENTS_NAMES.changed, data });
        };
        client.on("covNotifyUnconfirmed", forward);
        // notifications confirmées : acquitter, sinon l'automate les ré-émet puis abandonne
        client.on("covNotify", (data) => {
            try {
                client.simpleAckResponse({ address: data.address }, bacstack_1.default.enum.ConfirmedServiceChoice.CONFIRMED_COV_NOTIFICATION, data.invokeId);
            }
            catch (error) {
                (0, debug_logs_1.printDebugLog)("[COV] - unable to acknowledge confirmed notification", error.message);
            }
            forward(data);
        });
    }
    _sendEvent(data, socket) {
        // process.send(data);
        // eventEmitter.emit("message", data);
        const socketsToSend = socket ? [socket] : this.monitoredToSocketMap.get(data.key || "") || [];
        for (const socket of socketsToSend) {
            (0, debug_logs_1.printDebugLog)(`[COV] - ${data.key} changed - sending event to ${socket["socketId"]}`);
            this.ipc.server.emit(socket, constants_1.BACNET_COV_EVENT_NAME, data);
        }
    }
}
exports.SpinalCov = SpinalCov;
//# sourceMappingURL=cov.js.map
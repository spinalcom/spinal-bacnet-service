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
/*
 * COV avec plusieurs organs connectés au même service (un seul programme BACnet par machine).
 * Un organ qui se désabonne ou se déconnecte ne doit pas couper les notifications des autres.
 */
process.env.BACNET_PORT = process.env.BACNET_PORT_COV_SHARED || "47873"; // port et adresse propres à ce fichier (les fichiers de test tournent en parallèle)
process.env.BACNET_INTERFACE = "127.0.0.1";
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const simulator_1 = require("./helpers/simulator");
const BacnetUtilities_1 = __importDefault(require("../utils/BacnetUtilities"));
const cov_1 = require("../utils/cov");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const point = (instance, ip = "127.0.0.9") => ({ ip, object: { type: 0, instance } });
/** instance isolée de SpinalCov, sans BACnet : demandes envoyées à l'automate et événements reçus par organ */
function fakeCov() {
    const cov = cov_1.SpinalCov.getInstance();
    const bacnet = [];
    const received = {};
    cov.monitoredToSocketMap = new Map();
    cov.monitoredSubscriptions = new Map();
    cov.renewalTimers = new Map();
    cov._listenChangeEvent = () => undefined;
    cov._sendSubscribeRequestToBacnet = (_c_1, ip_1, o_1, ...args_1) => __awaiter(this, [_c_1, ip_1, o_1, ...args_1], void 0, function* (_c, ip, o, cancel = false) { return bacnet.push(`${cancel ? "annule" : "abonne"} ${ip}_${o.type}_${o.instance}`); });
    cov.ipc = { server: { emit: (s, _ev, d) => (received[s.socketId] = received[s.socketId] || []).push(`${d.eventName}:${d.key}`) } };
    const change = (key) => cov._sendEvent({ key, eventName: "changed" });
    return { cov, bacnet, received, change };
}
(0, node_test_1.test)("deux organs sur le même point : un seul enregistrement chacun, même s'il se réabonne", () => __awaiter(void 0, void 0, void 0, function* () {
    const { cov, received, change } = fakeCov();
    const A = { socketId: "A" };
    const B = { socketId: "B" };
    yield cov._subscribeToList([point(1)], A);
    yield cov._subscribeToList([point(1)], B);
    yield cov._subscribeToList([point(1)], A); // réabonnement (redémarrage de la supervision)
    strict_1.default.equal(cov.monitoredToSocketMap.get("127.0.0.9_0_1").length, 2);
    change("127.0.0.9_0_1");
    strict_1.default.deepEqual(received.A.filter((e) => e.startsWith("changed")), ["changed:127.0.0.9_0_1"], "pas de notification en double");
    strict_1.default.deepEqual(received.B.filter((e) => e.startsWith("changed")), ["changed:127.0.0.9_0_1"]);
}));
(0, node_test_1.test)("désabonnement d'un organ : l'abonnement auprès de l'automate reste pour l'autre, annulé avec le dernier", () => __awaiter(void 0, void 0, void 0, function* () {
    const { cov, bacnet, received, change } = fakeCov();
    const A = { socketId: "A" };
    const B = { socketId: "B" };
    yield cov._subscribeToList([point(1)], A);
    yield cov._subscribeToList([point(1)], B);
    bacnet.length = 0;
    yield cov._unsubscribeFromList([point(1)], A);
    strict_1.default.deepEqual(bacnet, [], "aucune annulation envoyée à l'automate");
    strict_1.default.ok(received.A.includes("unsubscribed:127.0.0.9_0_1"));
    strict_1.default.ok(cov.monitoredSubscriptions.has("127.0.0.9_0_1"), "abonnement conservé (renouvellement)");
    change("127.0.0.9_0_1");
    strict_1.default.ok(!received.A.includes("changed:127.0.0.9_0_1"), "A ne reçoit plus rien");
    strict_1.default.ok(received.B.includes("changed:127.0.0.9_0_1"), "B reçoit toujours");
    yield cov._unsubscribeFromList([point(1)], B);
    strict_1.default.deepEqual(bacnet, ["annule 127.0.0.9_0_1"]);
    strict_1.default.ok(!cov.monitoredSubscriptions.has("127.0.0.9_0_1"));
}));
(0, node_test_1.test)("organ déconnecté : retiré de tous ses points ; ceux qu'il était seul à suivre sont annulés", () => __awaiter(void 0, void 0, void 0, function* () {
    const { cov, bacnet, received, change } = fakeCov();
    const A = { socketId: "A" };
    const B = { socketId: "B" };
    yield cov._subscribeToList([point(1), point(2)], A);
    yield cov._subscribeToList([point(1)], B);
    bacnet.length = 0;
    yield cov.removeSocket(A);
    strict_1.default.deepEqual(bacnet, ["annule 127.0.0.9_0_2"]);
    strict_1.default.ok(!cov.monitoredSubscriptions.has("127.0.0.9_0_2"));
    strict_1.default.ok(!cov.renewalTimers.has("127.0.0.9_0_2"));
    strict_1.default.deepEqual(cov.monitoredToSocketMap.get("127.0.0.9_0_1"), [B]);
    received.A = [];
    change("127.0.0.9_0_1");
    change("127.0.0.9_0_2");
    strict_1.default.deepEqual(received.A, [], "plus rien vers l'organ déconnecté");
    strict_1.default.ok(received.B.includes("changed:127.0.0.9_0_1"));
    yield cov.removeSocket({ socketId: "inconnu" }); // sans effet
    strict_1.default.deepEqual(bacnet, ["annule 127.0.0.9_0_2"]);
}));
(0, node_test_1.test)("automate simulé : l'abonnement reste actif sur l'automate quand un seul des deux organs se désabonne", { skip: process.platform !== "linux" }, () => __awaiter(void 0, void 0, void 0, function* () {
    const port = Number(process.env.BACNET_PORT);
    const sim = new simulator_1.SimDevice({ deviceId: 704, name: "SIM-COV", address: "127.0.0.9", port }, port);
    yield sim.start();
    try {
        const cov = cov_1.SpinalCov.getInstance();
        delete cov._sendSubscribeRequestToBacnet; // vrais envois BACnet (remplacés par les tests précédents)
        delete cov._listenChangeEvent;
        cov.ipc = undefined; // repris du premier message reçu
        cov.monitoredToSocketMap = new Map();
        cov.monitoredSubscriptions = new Map();
        const received = { A: [], B: [] };
        const ipc = { server: { emit: (s, _ev, d) => received[s.socketId].push(`${d.eventName}:${d.key}`) } };
        const A = { socketId: "A" };
        const B = { socketId: "B" };
        cov.emit("message", { data: { eventName: "subscribe", data: [point(1)] }, ipc, socket: A });
        cov.emit("message", { data: { eventName: "subscribe", data: [point(1)] }, ipc, socket: B });
        yield sleep(800);
        strict_1.default.equal(sim.subs.length, 1, "un abonnement sur l'automate");
        cov.emit("message", { data: { eventName: "unsubscribe", data: [point(1)] }, ipc, socket: A });
        yield sleep(500);
        strict_1.default.ok(received.A.includes("unsubscribed:127.0.0.9_0_1"));
        strict_1.default.equal(sim.subs.length, 1, "toujours abonné pour B");
        cov.emit("message", { data: { eventName: "unsubscribe", data: [point(1)] }, ipc, socket: B });
        yield sleep(500);
        strict_1.default.equal(sim.subs.length, 0, "annulé avec le dernier organ");
    }
    finally {
        sim.stop();
    }
}));
(0, node_test_1.after)(() => {
    for (const t of cov_1.SpinalCov.getInstance().renewalTimers.values())
        clearTimeout(t);
    try {
        BacnetUtilities_1.default.getClient().close();
    }
    catch (e) {
        /* ignore */
    }
});
(0, node_test_1.test)("arrêt avec un automate muet : l'attente est bornée", () => __awaiter(void 0, void 0, void 0, function* () {
    const { cov } = fakeCov();
    yield cov._subscribeToList([point(1), point(2)], { socketId: "A" });
    cov._sendSubscribeRequestToBacnet = () => new Promise(() => undefined); // jamais de réponse
    const t0 = Date.now();
    const result = yield cov.cancelAll(150);
    strict_1.default.ok(Date.now() - t0 < 1000);
    strict_1.default.deepEqual(result, { total: 2, cancelled: 0 });
    strict_1.default.equal(cov.monitoredSubscriptions.size, 0);
}));
//# sourceMappingURL=cov-shared.test.js.map
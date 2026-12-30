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
 * Tests d'intégration contre des automates BACnet simulés (UDP en boucle locale, Linux : 127.0.0.x).
 * Verrouillent les correctifs : routage des notifications COV, découverte rapide, sonde sans
 * deviceId, type REAL des consignes analogiques, détection RPM via Protocol_Services_Supported.
 */
process.env.BACNET_PORT = process.env.BACNET_PORT || "47868";
process.env.BACNET_INTERFACE = "127.0.0.1";
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const simulator_1 = require("./helpers/simulator");
const BacnetUtilities_1 = __importDefault(require("../utils/BacnetUtilities"));
const cov_1 = require("../utils/cov");
const PORT = Number(process.env.BACNET_PORT);
const sims = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(0, node_test_1.before)(() => __awaiter(void 0, void 0, void 0, function* () {
    const cfgs = [
        { deviceId: 701, name: "SIM-A", address: "127.0.0.2", segmentation: 3 }, // RPM supporté, sans segmentation
        { deviceId: 702, name: "SIM-MUET", address: "127.0.0.3", answerWhoIs: false },
    ];
    for (const c of cfgs) {
        const s = new simulator_1.SimDevice(Object.assign(Object.assign({}, c), { port: PORT }), PORT);
        yield s.start();
        sims.push(s);
    }
}));
(0, node_test_1.after)(() => {
    sims.forEach((s) => s.stop());
    try {
        BacnetUtilities_1.default.getClient().close();
    }
    catch (e) {
        /* ignore */
    }
});
(0, node_test_1.test)("découverte unicast : fin anticipée et sonde sans deviceId", () => __awaiter(void 0, void 0, void 0, function* () {
    const t0 = Date.now();
    const devices = yield BacnetUtilities_1.default.discoverDevices({ mode: "unicast", ips: [{ id: 1, address: "127.0.0.2" }, { id: 2, address: "127.0.0.3" }] });
    strict_1.default.ok(Date.now() - t0 < 8000, "la découverte ne doit plus attendre 15 s");
    strict_1.default.deepEqual(devices.map((d) => d.deviceId).sort(), [701, 702]);
}));
(0, node_test_1.test)("écriture d'une consigne analogique en REAL (pas d'entier tronqué)", () => __awaiter(void 0, void 0, void 0, function* () {
    yield BacnetUtilities_1.default.writeProperty({ address: "127.0.0.2", deviceId: 701, objectId: { type: 2, instance: 1 }, value: 21.5, id: 1, priority: 8 });
    const last = sims[0].writes[sims[0].writes.length - 1];
    strict_1.default.equal(last.tag, 4);
    strict_1.default.equal(last.value, 21.5);
    strict_1.default.equal(sims[0].writes.length, 1, "aucune tentative refusée avant le bon type");
}));
(0, node_test_1.test)("RPM utilisé d'après Protocol_Services_Supported, sans lecture de disponibilité par paquet", () => __awaiter(void 0, void 0, void 0, function* () {
    const counts = { rp: 0, rpm: 0 };
    sims[0].client.on("readProperty", () => counts.rp++);
    sims[0].client.on("readPropertyMultiple", () => counts.rpm++);
    const objects = Array.from(sims[0].objects.values()).map((o) => ({ type: o.type, instance: o.instance }));
    const details = yield BacnetUtilities_1.default._getObjectDetail({ address: "127.0.0.2", deviceId: 701, SADR: "" }, objects);
    strict_1.default.equal(details.length, objects.length);
    strict_1.default.equal(counts.rpm, 1);
    // disponibilité + services supportés, et une relecture du nom pour le seul objet sans nom du simulateur
    strict_1.default.ok(counts.rp <= 3, `trop de ReadProperty : ${counts.rp}`);
}));
(0, node_test_1.test)("COV : les changements sont transmis au client abonné, identifiant entier, durée de vie finie", () => __awaiter(void 0, void 0, void 0, function* () {
    const received = [];
    const ipc = { server: { emit: (_s, _ev, d) => received.push(`${d.eventName}:${d.key}`) } };
    cov_1.SpinalCov.getInstance().emit("message", { data: { eventName: "subscribe", data: [{ ip: "127.0.0.2", object: { type: 0, instance: 1 } }] }, ipc, socket: { socketId: "test" } });
    yield sleep(1500);
    strict_1.default.ok(received.includes("subscribed:127.0.0.2_0_1"));
    strict_1.default.ok(received.some((r) => r === "changed:127.0.0.2_0_1"), "au moins une notification COV transmise");
    const sub = sims[0].subs[0];
    strict_1.default.ok(sub.processId > 0, "identifiant d'abonné entier non nul");
    strict_1.default.ok(Number.isFinite(sub.expires), "durée de vie finie");
}));
(0, node_test_1.test)("relâche d'une commande : NULL à la priorité demandée, y compris sur un point tout ou rien", () => __awaiter(void 0, void 0, void 0, function* () {
    const targets = [
        { objectId: { type: 4, instance: 1 }, value: 0 },
        { objectId: { type: 1, instance: 1 }, value: 60 },
        { objectId: { type: 19, instance: 1 }, value: 3 },
    ];
    for (const { objectId, value } of targets) {
        const request = { address: "127.0.0.2", deviceId: 701, objectId, id: 1, priority: 8 };
        const object = sims[0].objects.get(`${objectId.type}:${objectId.instance}`);
        yield BacnetUtilities_1.default.writeProperty(Object.assign(Object.assign({}, request), { value }));
        strict_1.default.equal(object.priorityArray[7], value);
        // la valeur est ignorée : le graphe ne transporte pas null
        yield BacnetUtilities_1.default.writeProperty(Object.assign(Object.assign({}, request), { value: 0, release: true }));
        strict_1.default.equal(object.priorityArray[7], null, `objet ${objectId.type}:${objectId.instance} non relâché`);
    }
}));
(0, node_test_1.test)("écriture refusée par une entrée : la raison est « lecture seule », pas le type du dernier essai", () => __awaiter(void 0, void 0, void 0, function* () {
    const request = { address: "127.0.0.2", deviceId: 701, objectId: { type: 0, instance: 2 }, value: 20, id: 1, priority: 8 };
    yield strict_1.default.rejects(BacnetUtilities_1.default.writeProperty(request), /Class:2 - Code:40/);
}));
(0, node_test_1.test)("état réel d'un point : Status_Flags, fiabilité et libellés, avec et sans ReadPropertyMultiple", () => __awaiter(void 0, void 0, void 0, function* () {
    const ai = sims[0].objects.get("0:1");
    Object.assign(ai, { overridden: true, fault: true });
    const device = { address: "127.0.0.2", deviceId: 701, SADR: "" };
    const objects = [{ type: 0, instance: 1 }, { type: 4, instance: 1 }, { type: 19, instance: 1 }, { type: 0, instance: 999 }];
    const check = (results) => {
        const [a, b, m, unknown] = results;
        strict_1.default.deepEqual(a.flags, { inAlarm: false, fault: true, overridden: true, outOfService: false });
        strict_1.default.equal(a.reliability, 7);
        strict_1.default.equal(a.activeText, undefined);
        strict_1.default.deepEqual(b.flags, { inAlarm: false, fault: false, overridden: false, outOfService: false });
        strict_1.default.equal(b.activeText, "Marche");
        strict_1.default.equal(b.inactiveText, "Arrêt");
        strict_1.default.ok(m.stateText.length >= 2, "libellés du multi-états");
        strict_1.default.ok(unknown.error, "objet inconnu signalé, sans faire échouer les autres");
        strict_1.default.equal(unknown.flags, undefined);
    };
    try {
        check(yield BacnetUtilities_1.default.getPointStatus(device, objects, { texts: true }));
        BacnetUtilities_1.default._setCachedCapability("rpm", device, false);
        check(yield BacnetUtilities_1.default.getPointStatus(device, objects, { texts: true }));
    }
    finally {
        BacnetUtilities_1.default._setCachedCapability("rpm", device, true);
        Object.assign(ai, { overridden: false, fault: false });
    }
}));
(0, node_test_1.test)("état et valeur lus ensemble, avec et sans ReadPropertyMultiple", () => __awaiter(void 0, void 0, void 0, function* () {
    const device = { address: "127.0.0.2", deviceId: 701, SADR: "" };
    const objects = [{ type: 3, instance: 1 }, { type: 0, instance: 2 }, { type: 19, instance: 1 }];
    const check = ([bi, ai, mv]) => {
        strict_1.default.equal(bi.value, false);
        strict_1.default.equal(bi.flags.inAlarm, true);
        strict_1.default.equal(ai.value, 18.5);
        strict_1.default.equal(mv.value, 2);
    };
    try {
        check(yield BacnetUtilities_1.default.getPointStatus(device, objects, { values: true }));
        BacnetUtilities_1.default._setCachedCapability("rpm", device, false);
        check(yield BacnetUtilities_1.default.getPointStatus(device, objects, { values: true }));
    }
    finally {
        BacnetUtilities_1.default._setCachedCapability("rpm", device, true);
    }
    const [plain] = yield BacnetUtilities_1.default.getPointStatus(device, objects);
    strict_1.default.equal(plain.value, undefined, "valeur seulement sur demande");
}));
(0, node_test_1.test)("arrêt du service : les abonnements COV restants sont annulés auprès de l'automate", () => __awaiter(void 0, void 0, void 0, function* () {
    const cov = cov_1.SpinalCov.getInstance();
    const ipc = { server: { emit: () => undefined } };
    cov.emit("message", { data: { eventName: "subscribe", data: [{ ip: "127.0.0.2", object: { type: 0, instance: 2 } }] }, ipc, socket: { socketId: "stop" } });
    yield sleep(300);
    strict_1.default.ok(sims[0].subs.some((s) => s.objectKey === "0:2"), "abonnement en place");
    const { total, cancelled } = yield cov.cancelAll(1000);
    strict_1.default.ok(total >= 1);
    strict_1.default.equal(cancelled, total);
    strict_1.default.equal(sims[0].subs.length, 0, "plus aucun abonnement dans l'automate");
    strict_1.default.equal(cov.renewalTimers.size, 0, "plus de renouvellement");
}));
//# sourceMappingURL=simulator-integration.test.js.map
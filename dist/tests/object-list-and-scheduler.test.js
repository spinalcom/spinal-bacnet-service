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
var __rest = (this && this.__rest) || function (s, e) {
    var t = {};
    for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p) && e.indexOf(p) < 0)
        t[p] = s[p];
    if (s != null && typeof Object.getOwnPropertySymbols === "function")
        for (var i = 0, p = Object.getOwnPropertySymbols(s); i < p.length; i++) {
            if (e.indexOf(p[i]) < 0 && Object.prototype.propertyIsEnumerable.call(s, p[i]))
                t[p[i]] = s[p[i]];
        }
    return t;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/*
 * Lecture fragmentée d'Object_List (la cause des lectures « infinies ») et ordonnanceur des requêtes IPC.
 */
process.env.BACNET_PORT = process.env.BACNET_PORT_OBJECT_LIST || "47869";
process.env.BACNET_INTERFACE = "127.0.0.1";
process.env.BACNET_APDU_TIMEOUT = "800";
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const simulator_1 = require("./helpers/simulator");
const BacnetUtilities_1 = __importDefault(require("../utils/BacnetUtilities"));
const requestContext_1 = require("../utils/requestContext");
const requestScheduler_1 = require("../utils/requestScheduler");
const PORT = Number(process.env.BACNET_PORT);
const sims = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEVICE = { type: 8 };
const device = (name) => ({ address: sims[name].cfg.address, deviceId: sims[name].cfg.deviceId, SADR: "" });
const expectedCount = (name) => sims[name].objects.size + 1; // + l'objet Device lui-même
(0, node_test_1.before)(() => __awaiter(void 0, void 0, void 0, function* () {
    const cfgs = [
        { key: "normal", deviceId: 801, name: "SIM-NORMAL", address: "127.0.0.4" },
        { key: "repeat", deviceId: 802, name: "SIM-REPEAT", address: "127.0.0.5", objectListQuirks: ["noCount", "repeatLast"] },
        { key: "empty", deviceId: 803, name: "SIM-EMPTY", address: "127.0.0.6", objectListQuirks: ["noCount", "emptyAfterEnd"] },
        { key: "slow", deviceId: 804, name: "SIM-SLOW", address: "127.0.0.7", responseDelayMs: 150 },
        { key: "lost", deviceId: 805, name: "SIM-LOST", address: "127.0.0.8" },
    ];
    for (let _b of cfgs) {
        const { key } = _b, c = __rest(_b, ["key"]);
        const sim = new simulator_1.SimDevice(Object.assign(Object.assign({}, c), { port: PORT }), PORT);
        yield sim.start();
        sims[key] = sim;
    }
}));
(0, node_test_1.after)(() => {
    Object.values(sims).forEach((s) => s.stop());
    try {
        BacnetUtilities_1.default.getClient().close();
    }
    catch (e) {
        /* ignore */
    }
});
(0, node_test_1.describe)("Object_List lu par index", () => {
    (0, node_test_1.test)("utilise la longueur (index 0) puis lit exactement N éléments, avec progression", () => __awaiter(void 0, void 0, void 0, function* () {
        const progress = [];
        const items = yield (0, requestContext_1.runWithRequestContext)({ id: "t1", name: "getItemListByFragment", deadline: Date.now() + 30000, cancelled: false, progress: (p) => progress.push(p) }, () => BacnetUtilities_1.default.getItemListByFragment(device("normal"), Object.assign(Object.assign({}, DEVICE), { instance: 801 })));
        strict_1.default.equal(items.length, expectedCount("normal"));
        const last = progress[progress.length - 1];
        strict_1.default.equal(last.stage, "objectList");
        strict_1.default.equal(last.done, last.total);
        strict_1.default.equal(last.total, expectedCount("normal"));
    }));
    (0, node_test_1.test)("éléments demandés par lots, lots réduits puis abandonnés si l'automate refuse", () => __awaiter(void 0, void 0, void 0, function* () {
        const LENGTH = 60;
        const utils = BacnetUtilities_1.default;
        const item = (index) => ({ type: 12, value: { type: 0, instance: index } });
        const run = (maxBatch_1, ...args_1) => __awaiter(void 0, [maxBatch_1, ...args_1], void 0, function* (maxBatch, answer = (index) => ({ id: 76, index, value: [item(index)] })) {
            const calls = { batches: [], single: 0 };
            const originals = { rpm: utils.readPropertyMultiple, rp: utils.readProperty, support: utils.deviceSupportsRpm };
            utils.deviceSupportsRpm = () => __awaiter(void 0, void 0, void 0, function* () { return true; });
            utils.readPropertyMultiple = (_a_1, _s_1, _b) => __awaiter(void 0, [_a_1, _s_1, _b], void 0, function* (_a, _s, [{ properties }]) {
                calls.batches.push(properties.length);
                if (properties.length > maxBatch)
                    throw new Error("BacnetAbort - Reason:4");
                return { values: [{ values: properties.map((p) => answer(p.index)) }] };
            });
            utils.readProperty = (_a_1, _s_1, _o_1, _p_1, _b) => __awaiter(void 0, [_a_1, _s_1, _o_1, _p_1, _b], void 0, function* (_a, _s, _o, _p, { arrayIndex }) {
                if (arrayIndex === 0)
                    return { values: [{ value: LENGTH }] };
                calls.single++;
                return { values: [item(arrayIndex)] };
            });
            try {
                const list = yield BacnetUtilities_1.default.getItemListByFragment({ address: "10.0.0.1", deviceId: 1 }, { type: 8, instance: 1 });
                strict_1.default.deepEqual(list.map((o) => o.value.instance), Array.from({ length: LENGTH }, (_, i) => i + 1), "liste complète et dans l'ordre");
            }
            finally {
                Object.assign(utils, { readPropertyMultiple: originals.rpm, readProperty: originals.rp, deviceSupportsRpm: originals.support });
            }
            return calls;
        });
        strict_1.default.deepEqual(yield run(25), { batches: [25, 25, 10], single: 0 });
        strict_1.default.deepEqual(yield run(8), { batches: [25, 8, 8, 8, 8, 8, 8, 8, 4], single: 0 });
        strict_1.default.deepEqual(yield run(1), { batches: [25, 8], single: LENGTH });
        // un élément en erreur dans le lot : relu seul
        const holes = yield run(25, (index) => (index === 7 ? { id: 76, index, value: [{ type: 105, value: { errorClass: 2, errorCode: 42 } }] } : { id: 76, index, value: [item(index)] }));
        strict_1.default.equal(holes.single, 1);
        // index ignoré par l'automate (il renvoie toute la liste) : lecture un par un
        const ignored = yield run(25, () => ({ id: 76, index: 4294967295, value: [item(1), item(2)] }));
        strict_1.default.equal(ignored.single, LENGTH);
    }));
    (0, node_test_1.test)("se termine quand l'automate répète le dernier élément au lieu d'une erreur (boucle infinie auparavant)", () => __awaiter(void 0, void 0, void 0, function* () {
        const t0 = Date.now();
        const items = yield BacnetUtilities_1.default.getItemListByFragment(device("repeat"), Object.assign(Object.assign({}, DEVICE), { instance: 802 }));
        strict_1.default.equal(items.length, expectedCount("repeat"));
        strict_1.default.ok(Date.now() - t0 < 10000);
    }));
    (0, node_test_1.test)("se termine quand l'automate renvoie une liste vide après le dernier élément", () => __awaiter(void 0, void 0, void 0, function* () {
        const items = yield BacnetUtilities_1.default.getItemListByFragment(device("empty"), Object.assign(Object.assign({}, DEVICE), { instance: 803 }));
        strict_1.default.equal(items.length, expectedCount("empty"));
    }));
    (0, node_test_1.test)("_getDeviceObjectList filtre par type, même en mode fragmenté", () => __awaiter(void 0, void 0, void 0, function* () {
        const analog = yield BacnetUtilities_1.default._getDeviceObjectList(device("repeat"), [0, 1, 2], true);
        const expected = Array.from(sims.repeat.objects.values()).filter((o) => [0, 1, 2].includes(o.type)).length;
        strict_1.default.equal(analog.length, expected);
    }));
    (0, node_test_1.test)("s'interrompt à l'échéance de la requête", () => __awaiter(void 0, void 0, void 0, function* () {
        yield strict_1.default.rejects((0, requestContext_1.runWithRequestContext)({ id: "t2", name: "getItemListByFragment", deadline: Date.now() + 200, cancelled: false }, () => BacnetUtilities_1.default.getItemListByFragment(device("slow"), Object.assign(Object.assign({}, DEVICE), { instance: 804 }))), (error) => error instanceof requestContext_1.RequestCancelledError && error.reason === "timeout");
    }));
});
(0, node_test_1.describe)("ordonnanceur des requêtes", () => {
    const done = () => {
        let resolve;
        const promise = new Promise((r) => (resolve = r));
        return { promise, resolve };
    };
    (0, node_test_1.test)("priorité : une écriture passe devant les lectures lourdes en attente", () => __awaiter(void 0, void 0, void 0, function* () {
        const order = [];
        const scheduler = new requestScheduler_1.RequestScheduler((name) => __awaiter(void 0, void 0, void 0, function* () {
            order.push(name);
            yield sleep(30);
        }), { maxConcurrent: 1 });
        const results = [done(), done(), done()];
        scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, [1]] }, { clientKey: "c", requestId: "1", onDone: results[0].resolve });
        scheduler.submit({ id: "2", name: "_getObjectDetail", parameters: [{ address: "b" }, [2]] }, { clientKey: "c", requestId: "2", onDone: results[1].resolve });
        scheduler.submit({ id: "3", name: "writeProperty", parameters: [{ address: "c" }] }, { clientKey: "c", requestId: "3", onDone: results[2].resolve });
        yield Promise.all(results.map((r) => r.promise));
        strict_1.default.deepEqual(order, ["_getObjectDetail", "writeProperty", "_getObjectDetail"]);
    }));
    (0, node_test_1.test)("une seule lecture lourde à la fois par automate, les lectures courtes ne sont pas bloquées", () => __awaiter(void 0, void 0, void 0, function* () {
        const running = new Map();
        let maxSameDevice = 0;
        let readDuringBulk = false;
        const scheduler = new requestScheduler_1.RequestScheduler((name, params) => __awaiter(void 0, void 0, void 0, function* () {
            const key = `${name}|${(0, requestScheduler_1.deviceKeyOf)(params)}`;
            if (name === "_getChildrenNewValue" && (running.get(`_getDeviceObjectList|${(0, requestScheduler_1.deviceKeyOf)(params)}`) || 0) > 0)
                readDuringBulk = true;
            running.set(key, (running.get(key) || 0) + 1);
            maxSameDevice = Math.max(maxSameDevice, running.get(`_getDeviceObjectList|a|`) || 0);
            yield sleep(50);
            running.set(key, running.get(key) - 1);
        }));
        const results = [done(), done(), done()];
        scheduler.submit({ id: "1", name: "_getDeviceObjectList", parameters: [{ address: "a" }, [0]] }, { clientKey: "c", requestId: "1", onDone: results[0].resolve });
        scheduler.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "a" }, [1]] }, { clientKey: "c", requestId: "2", onDone: results[1].resolve });
        scheduler.submit({ id: "3", name: "_getChildrenNewValue", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "3", onDone: results[2].resolve });
        yield Promise.all(results.map((r) => r.promise));
        strict_1.default.equal(maxSameDevice, 1);
        strict_1.default.ok(readDuringBulk, "la supervision doit pouvoir lire pendant une lecture de liste d'objets");
    }));
    (0, node_test_1.test)("automates MS/TP derrière un même routeur : une seule lecture lourde à la fois", () => __awaiter(void 0, void 0, void 0, function* () {
        let running = 0;
        let max = 0;
        const scheduler = new requestScheduler_1.RequestScheduler(() => __awaiter(void 0, void 0, void 0, function* () {
            running++;
            max = Math.max(max, running);
            yield sleep(40);
            running--;
        }));
        const results = [done(), done(), done()];
        [1, 2, 3].forEach((adr, i) => scheduler.submit({ id: String(i), name: "_getDeviceObjectList", parameters: [{ address: "10.0.0.9", SADR: { net: 5, adr: [adr] } }, [0]] }, { clientKey: "c", requestId: String(i), onDone: results[i].resolve }));
        yield Promise.all(results.map((r) => r.promise));
        strict_1.default.equal(max, 1);
    }));
    (0, node_test_1.test)("mutualise deux lectures identiques en cours", () => __awaiter(void 0, void 0, void 0, function* () {
        let calls = 0;
        const scheduler = new requestScheduler_1.RequestScheduler(() => __awaiter(void 0, void 0, void 0, function* () {
            calls++;
            yield sleep(30);
            return 42;
        }));
        const a = done();
        const b = done();
        const params = [{ address: "x" }, [0, 1]];
        scheduler.submit({ id: "1", name: "_getDeviceObjectList", parameters: params }, { clientKey: "org1", requestId: "1", onDone: a.resolve });
        scheduler.submit({ id: "2", name: "_getDeviceObjectList", parameters: params }, { clientKey: "org2", requestId: "2", onDone: b.resolve });
        strict_1.default.deepEqual(yield a.promise, { status: "success", data: 42 });
        strict_1.default.deepEqual(yield b.promise, { status: "success", data: 42 });
        strict_1.default.equal(calls, 1);
    }));
    (0, node_test_1.test)("échéance : une fonction qui ne rend jamais la main reçoit quand même une réponse", () => __awaiter(void 0, void 0, void 0, function* () {
        const scheduler = new requestScheduler_1.RequestScheduler(() => new Promise(() => undefined));
        const r = done();
        scheduler.submit({ id: "1", name: "pingDevice", parameters: ["h"], timeoutMs: 200 }, { clientKey: "c", requestId: "1", onDone: r.resolve });
        const result = yield r.promise;
        strict_1.default.equal(result.status, "error");
        strict_1.default.equal(result.code, "timeout");
    }));
    (0, node_test_1.test)("annulation et déconnexion : la boucle s'arrête au prochain point de contrôle", () => __awaiter(void 0, void 0, void 0, function* () {
        let iterations = 0;
        const scheduler = new requestScheduler_1.RequestScheduler(() => __awaiter(void 0, void 0, void 0, function* () {
            for (;;) {
                (0, requestContext_1.throwIfCancelled)();
                iterations++;
                (0, requestContext_1.reportProgress)({ stage: "loop", done: iterations });
                yield sleep(10);
            }
        }));
        const r = done();
        const progress = [];
        scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "z" }, []] }, { clientKey: "org", requestId: "1", onDone: r.resolve, onProgress: (p) => progress.push(p) });
        yield sleep(60);
        strict_1.default.equal(scheduler.cancelClient("org"), 1);
        const before = iterations;
        yield sleep(60);
        strict_1.default.ok(iterations - before <= 1, "la boucle doit s'arrêter");
        strict_1.default.ok(progress.some((p) => p.state === "running"));
    }));
    (0, node_test_1.test)("battement de cœur pendant une exécution longue", () => __awaiter(void 0, void 0, void 0, function* () {
        const scheduler = new requestScheduler_1.RequestScheduler(() => sleep(250), { heartbeatMs: 50 });
        const r = done();
        const progress = [];
        scheduler.submit({ id: "1", name: "pingDevice", parameters: ["h"] }, { clientKey: "c", requestId: "1", onDone: r.resolve, onProgress: (p) => progress.push(p) });
        yield r.promise;
        strict_1.default.ok(progress.length >= 3, `battements reçus : ${progress.length}`);
    }));
    (0, node_test_1.test)("battement de cœur pendant l'attente en file", () => __awaiter(void 0, void 0, void 0, function* () {
        const scheduler = new requestScheduler_1.RequestScheduler(() => sleep(260), { maxConcurrent: 1, heartbeatMs: 50 });
        const first = done();
        const second = done();
        const progress = [];
        scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "1", onDone: first.resolve });
        scheduler.submit({ id: "2", name: "_getObjectDetail", parameters: [{ address: "b" }, []] }, { clientKey: "c", requestId: "2", onDone: second.resolve, onProgress: (p) => progress.push(p) });
        yield first.promise;
        const queued = progress.filter((p) => p.state === "queued");
        strict_1.default.ok(queued.length >= 3, `signaux reçus en file : ${queued.length}`);
        yield second.promise;
    }));
    (0, node_test_1.test)("échéance glissante : une requête qui progresse n'expire pas, une requête muette si", () => __awaiter(void 0, void 0, void 0, function* () {
        const scheduler = new requestScheduler_1.RequestScheduler(() => __awaiter(void 0, void 0, void 0, function* () {
            for (let i = 0; i < 8; i++) {
                (0, requestContext_1.throwIfCancelled)();
                (0, requestContext_1.reportProgress)({ stage: "objectList", done: i, total: 8 });
                yield sleep(60);
            }
            return "fini";
        }), { maxRunMs: 5000 });
        const r = done();
        // 8 × 60 ms = 480 ms > échéance de 200 ms, mais chaque étape la repousse
        scheduler.submit({ id: "1", name: "_getDeviceObjectList", parameters: [{ address: "a" }, []], timeoutMs: 200 }, { clientKey: "c", requestId: "1", onDone: r.resolve });
        strict_1.default.deepEqual(yield r.promise, { status: "success", data: "fini" });
        const capped = new requestScheduler_1.RequestScheduler(() => __awaiter(void 0, void 0, void 0, function* () {
            for (;;) {
                (0, requestContext_1.throwIfCancelled)();
                (0, requestContext_1.reportProgress)({ stage: "objectList" });
                yield sleep(40);
            }
        }), { maxRunMs: 300 });
        const c = done();
        const t0 = Date.now();
        capped.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "b" }, []], timeoutMs: 100 }, { clientKey: "c", requestId: "2", onDone: c.resolve });
        const result = yield c.promise;
        strict_1.default.equal(result.code, "timeout");
        strict_1.default.ok(Date.now() - t0 < 1500, "plafond maxRunMs respecté");
    }));
    (0, node_test_1.test)("un pas en échec ne repousse pas l'échéance (automate perdu : la requête expire)", () => __awaiter(void 0, void 0, void 0, function* () {
        const scheduler = new requestScheduler_1.RequestScheduler(() => __awaiter(void 0, void 0, void 0, function* () {
            for (;;) {
                (0, requestContext_1.throwIfCancelled)();
                (0, requestContext_1.reportProgress)({ stage: "objectDetail", failed: true });
                yield sleep(30);
            }
        }), { maxRunMs: 5000 });
        const r = done();
        const t0 = Date.now();
        scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []], timeoutMs: 150 }, { clientKey: "c", requestId: "1", onDone: r.resolve });
        const result = yield r.promise;
        strict_1.default.equal(result.code, "timeout");
        strict_1.default.ok(Date.now() - t0 < 1000, `expirée après ${Date.now() - t0} ms`);
    }));
    (0, node_test_1.test)("lectures lourdes : leur attente en file a sa propre limite, plus longue", () => __awaiter(void 0, void 0, void 0, function* () {
        const scheduler = new requestScheduler_1.RequestScheduler(() => sleep(250), { queueTimeoutMs: 80, bulkQueueTimeoutMs: 5000, heartbeatMs: 20 });
        const first = done();
        const second = done();
        // même automate : la seconde attend la première (250 ms), bien au-delà de queueTimeoutMs
        scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "1", onDone: first.resolve });
        scheduler.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "2", onDone: second.resolve });
        strict_1.default.equal((yield first.promise).status, "success");
        strict_1.default.equal((yield second.promise).status, "success");
        const strict = new requestScheduler_1.RequestScheduler(() => sleep(250), { queueTimeoutMs: 80, bulkQueueTimeoutMs: 80, heartbeatMs: 20 });
        const a = done();
        const b = done();
        strict.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "1", onDone: a.resolve });
        strict.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "2", onDone: b.resolve });
        strict_1.default.equal((yield b.promise).code, "timeout");
        yield a.promise;
    }));
});
(0, node_test_1.describe)("détail des objets : objets illisibles et automate perdu", () => {
    (0, node_test_1.test)("un paquet entièrement illisible est sauté, les autres objets sont rendus (avant : toute la lecture échouait)", () => __awaiter(void 0, void 0, void 0, function* () {
        const real = Array.from(sims.normal.objects.values()).map((o) => ({ type: o.type, instance: o.instance }));
        const unknown = Array.from({ length: 10 }, (_, i) => ({ type: 0, instance: 90000 + i }));
        // le simulateur répond objet par objet ; on simule un automate qui rejette tout le paquet
        const utils = BacnetUtilities_1.default;
        const rpm = utils._getObjectDetailWithReadPropertyMultiple;
        utils._getObjectDetailWithReadPropertyMultiple = function (dev, objects, skip) {
            return __awaiter(this, void 0, void 0, function* () {
                if (objects.some((o) => o.instance >= 90000))
                    throw new Error("reject:whole packet");
                return rpm.call(this, dev, objects, skip);
            });
        };
        try {
            const details = yield BacnetUtilities_1.default._getObjectDetail(device("normal"), [...unknown, ...real]);
            strict_1.default.deepEqual(details.map((d) => d.instance).sort(), real.map((o) => o.instance).sort());
        }
        finally {
            utils._getObjectDetailWithReadPropertyMultiple = rpm;
        }
    }));
    (0, node_test_1.test)("automate perdu en cours de lecture : arrêt rapide avec « Device is not available »", () => __awaiter(void 0, void 0, void 0, function* () {
        const objects = Array.from(sims.lost.objects.values()).map((o) => ({ type: o.type, instance: o.instance }));
        // assez d'objets pour plusieurs paquets
        const many = Array.from({ length: 6 }, () => objects).flat();
        let stopped = false;
        const t0 = Date.now();
        yield strict_1.default.rejects((0, requestContext_1.runWithRequestContext)({
            id: "lost",
            name: "_getObjectDetail",
            deadline: Date.now() + 120000,
            cancelled: false,
            progress: (p) => {
                if (!stopped && (p.done || 0) > 0) {
                    stopped = true;
                    sims.lost.stop();
                }
            },
        }, () => BacnetUtilities_1.default._getObjectDetail(device("lost"), many)), /Device is not available/);
        strict_1.default.ok(stopped, "l'automate a bien été arrêté pendant la lecture");
        strict_1.default.ok(Date.now() - t0 < 30000, `arrêt après ${Date.now() - t0} ms`);
    }));
});
//# sourceMappingURL=object-list-and-scheduler.test.js.map
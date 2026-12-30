"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestScheduler = void 0;
exports.laneOf = laneOf;
exports.deviceKeyOf = deviceKeyOf;
exports.bulkKeyOf = bulkKeyOf;
/*
 * Ordonnanceur des requêtes reçues des organs.
 *
 * Avant : chaque message IPC lançait immédiatement sa fonction, sans limite ni échéance. Une lecture
 * de liste d'objets bloquée (boucle de lecture fragmentée) tournait indéfiniment et la réponse,
 * attendue 5 min par l'organ, n'arrivait jamais ; plusieurs lectures lourdes sur un même automate
 * se marchaient dessus et faisaient expirer la supervision.
 *
 * Maintenant :
 *  - files par priorité : écriture > lecture courte > lecture lourde / découverte ;
 *  - concurrence globale bornée, au plus une lecture lourde par automate (par routeur pour le MS/TP)
 *    et quelques-unes en tout ;
 *  - échéance par requête (fournie par l'organ, sinon valeur par défaut de la file) et délai
 *    d'attente maximal en file ; une requête expirée est abandonnée au prochain point de contrôle ;
 *  - annulation explicite (message de l'organ) ou à la déconnexion de l'organ ;
 *  - progression et battements de cœur renvoyés à l'organ pendant l'exécution, et aussi pendant
 *    l'attente en file (sinon l'organ croyait le service muet et abandonnait une requête simplement en attente) ;
 *  - échéance glissante : une requête qui progresse (liste d'objets, détail…) voit son échéance
 *    repoussée de `timeoutMs` à chaque étape, dans la limite de `maxRunMs` ; seule une requête qui
 *    n'avance plus expire (avant : une longue lecture qui avançait encore était coupée à l'échéance fixe) ;
 *  - mutualisation des requêtes de lecture identiques déjà en cours.
 */
const requestContext_1 = require("./requestContext");
const LANE_PRIORITY = ["write", "read", "bulk", "discovery"];
const METHOD_LANES = {
    writeProperty: "write",
    discoverDevices: "discovery",
    _getDeviceObjectList: "bulk",
    getItemListByFragment: "bulk",
    _getObjectDetail: "bulk",
};
/** lectures sans effet de bord : une requête identique en cours peut être partagée */
const COALESCABLE = new Set(["_getDeviceObjectList", "getItemListByFragment", "_getObjectDetail", "_getPropertyValue", "getDeviceId", "pingDevice", "getPointStatus"]);
function laneOf(name) {
    return METHOD_LANES[name] || "read";
}
/** Clé de l'automate visé, déduite des paramètres (IDevice, IWriteRequest ou adresse). */
function deviceKeyOf(parameters) {
    const first = parameters === null || parameters === void 0 ? void 0 : parameters[0];
    if (first && typeof first === "object" && typeof first.address === "string") {
        const sadr = first.SADR && typeof first.SADR === "object" && Object.keys(first.SADR).length ? JSON.stringify(first.SADR) : "";
        return `${first.address}|${sadr}`;
    }
    if (typeof first === "string") {
        const sadr = parameters[1] && typeof parameters[1] === "object" ? JSON.stringify(parameters[1]) : "";
        return `${first}|${sadr}`;
    }
    return null;
}
/**
 * Clé de sérialisation des lectures lourdes : l'automate, ou le routeur pour les automates MS/TP
 * (même IP, SADR différent) — un bus MS/TP est lent : deux inventaires en parallèle s'y gênent.
 */
function bulkKeyOf(parameters) {
    const first = parameters === null || parameters === void 0 ? void 0 : parameters[0];
    if (first && typeof first === "object" && typeof first.address === "string") {
        const hasSadr = first.SADR && typeof first.SADR === "object" && Object.keys(first.SADR).length > 0;
        if (hasSadr)
            return `router:${first.address}`;
    }
    return deviceKeyOf(parameters);
}
class RequestScheduler {
    constructor(execute, options = {}) {
        var _a, _b, _c, _d, _e, _f, _g;
        this.execute = execute;
        this.queues = { control: [], write: [], read: [], bulk: [], discovery: [] };
        this.running = new Set();
        this.bySubscriber = new Map(); // `${clientKey}|${requestId}` -> job
        this.byCoalesceKey = new Map();
        this.queueBeat = null;
        this.options = {
            maxConcurrent: (_a = options.maxConcurrent) !== null && _a !== void 0 ? _a : 24,
            maxBulk: (_b = options.maxBulk) !== null && _b !== void 0 ? _b : 4,
            maxDiscovery: (_c = options.maxDiscovery) !== null && _c !== void 0 ? _c : 2,
            queueTimeoutMs: (_d = options.queueTimeoutMs) !== null && _d !== void 0 ? _d : 5 * 60 * 1000,
            bulkQueueTimeoutMs: (_e = options.bulkQueueTimeoutMs) !== null && _e !== void 0 ? _e : 60 * 60 * 1000,
            heartbeatMs: (_f = options.heartbeatMs) !== null && _f !== void 0 ? _f : 10 * 1000,
            maxRunMs: (_g = options.maxRunMs) !== null && _g !== void 0 ? _g : 2 * 60 * 60 * 1000,
            defaultTimeouts: Object.assign({ control: 30 * 1000, write: 30 * 1000, read: 2 * 60 * 1000, bulk: 15 * 60 * 1000, discovery: 5 * 60 * 1000 }, (options.defaultTimeouts || {})),
        };
    }
    /** Ajoute une requête ; le résultat est rendu via subscriber.onDone. */
    submit(request, subscriber, lane = laneOf(request.name)) {
        var _a, _b, _c;
        const coalesceKey = COALESCABLE.has(request.name) ? `${request.name}|${safeStringify(request.parameters)}` : null;
        const shared = coalesceKey ? this.byCoalesceKey.get(coalesceKey) : undefined;
        if (shared && !((_a = shared.context) === null || _a === void 0 ? void 0 : _a.cancelled)) {
            shared.subscribers.push(subscriber);
            this.bySubscriber.set(subKey(subscriber), shared);
            if (shared.context)
                (_b = subscriber.onProgress) === null || _b === void 0 ? void 0 : _b.call(subscriber, Object.assign({ state: "running" }, (shared.lastProgress || { stage: "running" })));
            return;
        }
        const job = { request, lane, deviceKey: deviceKeyOf(request.parameters), bulkKey: bulkKeyOf(request.parameters), coalesceKey, subscribers: [subscriber], enqueuedAt: Date.now() };
        this.bySubscriber.set(subKey(subscriber), job);
        if (coalesceKey)
            this.byCoalesceKey.set(coalesceKey, job);
        if (lane === "control") {
            this.start(job);
            return;
        }
        this.queues[lane].push(job);
        (_c = subscriber.onProgress) === null || _c === void 0 ? void 0 : _c.call(subscriber, { state: "queued", stage: "queued", position: this.queues[lane].length });
        this.pump();
        this.syncQueueBeat();
    }
    /** Annule la requête d'un client (message explicite ou expiration côté organ). */
    cancel(clientKey, requestId, reason = "cancelled") {
        const key = `${clientKey}|${requestId}`;
        const job = this.bySubscriber.get(key);
        if (!job)
            return false;
        const subscriber = job.subscribers.find((s) => subKey(s) === key);
        this.detach(job, key);
        subscriber === null || subscriber === void 0 ? void 0 : subscriber.onDone({ status: "error", error: `request ${reason}`, code: reason });
        if (job.subscribers.length === 0)
            this.abort(job, reason);
        return true;
    }
    /** Annule toutes les requêtes d'un client déconnecté. */
    cancelClient(clientKey) {
        let count = 0;
        for (const [key, job] of Array.from(this.bySubscriber.entries())) {
            if (!key.startsWith(`${clientKey}|`))
                continue;
            this.detach(job, key);
            if (job.subscribers.length === 0)
                this.abort(job, "disconnected");
            count++;
        }
        return count;
    }
    stats() {
        const queued = Object.fromEntries(Object.entries(this.queues).map(([lane, jobs]) => [lane, jobs.length]));
        const running = Array.from(this.running).map((job) => ({
            name: job.request.name,
            lane: job.lane,
            device: job.deviceKey,
            subscribers: job.subscribers.length,
            runningForMs: job.startedAt ? Date.now() - job.startedAt : 0,
            progress: job.lastProgress,
        }));
        return { queued, running };
    }
    // ------------------------------------------------------------------ interne
    timeoutOf(job) {
        const requested = Number(job.request.timeoutMs);
        return Number.isFinite(requested) && requested > 0 ? requested : this.options.defaultTimeouts[job.lane];
    }
    queueTimeoutOf(job) {
        return job.lane === "bulk" ? Math.max(this.options.bulkQueueTimeoutMs, this.options.queueTimeoutMs) : this.options.queueTimeoutMs;
    }
    detach(job, key) {
        job.subscribers = job.subscribers.filter((s) => subKey(s) !== key);
        this.bySubscriber.delete(key);
    }
    abort(job, reason) {
        if (job.context) {
            // en cours : la fonction s'arrêtera au prochain throwIfCancelled()
            job.context.cancelled = true;
            job.context.reason = reason;
            return;
        }
        // encore en file : on la retire
        const queue = this.queues[job.lane];
        const index = queue.indexOf(job);
        if (index >= 0)
            queue.splice(index, 1);
        if (job.coalesceKey && this.byCoalesceKey.get(job.coalesceKey) === job)
            this.byCoalesceKey.delete(job.coalesceKey);
        this.syncQueueBeat();
    }
    countRunning(predicate) {
        let n = 0;
        for (const job of this.running)
            if (predicate(job))
                n++;
        return n;
    }
    canStart(job) {
        if (job.lane === "bulk") {
            if (this.countRunning((j) => j.lane === "bulk") >= this.options.maxBulk)
                return false;
            if (job.bulkKey && this.countRunning((j) => j.lane === "bulk" && j.bulkKey === job.bulkKey) > 0)
                return false;
        }
        if (job.lane === "discovery" && this.countRunning((j) => j.lane === "discovery") >= this.options.maxDiscovery)
            return false;
        return true;
    }
    pump() {
        this.expireQueued();
        for (const lane of LANE_PRIORITY) {
            const queue = this.queues[lane];
            for (let i = 0; i < queue.length;) {
                if (this.countRunning((j) => j.lane !== "control") >= this.options.maxConcurrent)
                    return;
                const job = queue[i];
                if (!this.canStart(job)) {
                    i++;
                    continue;
                }
                queue.splice(i, 1);
                this.start(job);
            }
        }
    }
    /** Battement de cœur des requêtes en file : l'organ sait que le service est vivant et la requête attendue. */
    syncQueueBeat() {
        var _a, _b;
        const hasQueued = LANE_PRIORITY.some((lane) => this.queues[lane].length > 0);
        if (hasQueued && !this.queueBeat) {
            this.queueBeat = setInterval(() => {
                this.expireQueued();
                for (const lane of LANE_PRIORITY) {
                    this.queues[lane].forEach((job, index) => {
                        var _a;
                        for (const subscriber of job.subscribers)
                            (_a = subscriber.onProgress) === null || _a === void 0 ? void 0 : _a.call(subscriber, { state: "queued", stage: "queued", position: index + 1 });
                    });
                }
                this.syncQueueBeat();
            }, this.options.heartbeatMs);
            (_b = (_a = this.queueBeat).unref) === null || _b === void 0 ? void 0 : _b.call(_a);
        }
        else if (!hasQueued && this.queueBeat) {
            clearInterval(this.queueBeat);
            this.queueBeat = null;
        }
    }
    expireQueued() {
        const now = Date.now();
        for (const lane of LANE_PRIORITY) {
            const queue = this.queues[lane];
            for (const job of queue.filter((j) => now - j.enqueuedAt > this.queueTimeoutOf(j))) {
                queue.splice(queue.indexOf(job), 1);
                this.finish(job, { status: "error", error: `[${job.request.name}] request waited more than ${this.queueTimeoutOf(job)} ms in queue`, code: "timeout" });
            }
        }
    }
    start(job) {
        var _a, _b;
        const timeoutMs = this.timeoutOf(job);
        const startedAt = Date.now();
        const hardDeadline = startedAt + Math.max(timeoutMs, this.options.maxRunMs);
        const context = {
            id: job.request.id,
            name: job.request.name,
            deadline: startedAt + timeoutMs,
            cancelled: false,
            progress: (info) => {
                // la requête avance : son échéance est repoussée (dans la limite de maxRunMs) ; un pas en échec ne la repousse pas
                if (!info.failed)
                    context.deadline = Math.min(hardDeadline, Math.max(context.deadline, Date.now() + timeoutMs));
                this.emitProgress(job, info);
            },
        };
        job.context = context;
        job.startedAt = startedAt;
        this.running.add(job);
        this.emitProgress(job, { stage: "running" });
        // battement de cœur : prouve à l'organ que la requête avance même sans étape de progression
        job.heartbeat = setInterval(() => this.emitProgress(job, job.lastProgress || { stage: "running" }, true), this.options.heartbeatMs);
        (_b = (_a = job.heartbeat).unref) === null || _b === void 0 ? void 0 : _b.call(_a);
        // filet de sécurité : si la fonction ne vérifie jamais l'annulation, on répond quand même à l'échéance
        // (réarmé tant que l'échéance glissante a été repoussée)
        let watchdog;
        const armWatchdog = () => {
            var _a;
            watchdog = setTimeout(() => {
                if (job.finished)
                    return;
                if (!context.cancelled && Date.now() < context.deadline)
                    return armWatchdog();
                context.cancelled = true;
                context.reason = context.reason || "timeout";
                const waited = Date.now() - startedAt;
                this.finish(job, { status: "error", error: `[${job.request.name}] request timed out after ${waited} ms (no progress for ${timeoutMs} ms or more than ${this.options.maxRunMs} ms in all)`, code: "timeout" });
            }, Math.max(0, context.deadline - Date.now()) + 1000);
            (_a = watchdog.unref) === null || _a === void 0 ? void 0 : _a.call(watchdog);
        };
        armWatchdog();
        (0, requestContext_1.runWithRequestContext)(context, () => this.execute(job.request.name, job.request.parameters))
            .then((data) => this.finish(job, { status: "success", data }))
            .catch((error) => {
            const code = error instanceof requestContext_1.RequestCancelledError ? error.reason : undefined;
            this.finish(job, { status: "error", error: (error === null || error === void 0 ? void 0 : error.message) || String(error), code });
        })
            .finally(() => clearTimeout(watchdog));
    }
    emitProgress(job, info, heartbeat = false) {
        var _a, _b;
        if (!heartbeat) {
            // limite le débit : au plus une progression toutes les 300 ms, sauf fin d'étape
            const now = Date.now();
            const last = job.lastEmitAt || 0;
            const isStepEnd = info.total !== undefined && info.done === info.total;
            const isNewStage = info.stage !== ((_a = job.lastProgress) === null || _a === void 0 ? void 0 : _a.stage);
            job.lastProgress = info;
            if (now - last < 300 && !isStepEnd && !isNewStage)
                return;
            job.lastEmitAt = now;
        }
        for (const subscriber of job.subscribers)
            (_b = subscriber.onProgress) === null || _b === void 0 ? void 0 : _b.call(subscriber, Object.assign({ state: "running" }, info));
    }
    finish(job, result) {
        if (job.finished)
            return;
        job.finished = true;
        if (job.heartbeat)
            clearInterval(job.heartbeat);
        this.running.delete(job);
        if (job.coalesceKey && this.byCoalesceKey.get(job.coalesceKey) === job)
            this.byCoalesceKey.delete(job.coalesceKey);
        const subscribers = job.subscribers;
        job.subscribers = [];
        for (const subscriber of subscribers) {
            this.bySubscriber.delete(subKey(subscriber));
            try {
                subscriber.onDone(result);
            }
            catch (error) {
                /* socket fermée entre-temps */
            }
        }
        setImmediate(() => {
            this.pump();
            this.syncQueueBeat();
        });
    }
}
exports.RequestScheduler = RequestScheduler;
function subKey(subscriber) {
    return `${subscriber.clientKey}|${subscriber.requestId}`;
}
function safeStringify(value) {
    try {
        return JSON.stringify(value);
    }
    catch (error) {
        return String(Math.random()); // non sérialisable : pas de mutualisation
    }
}
//# sourceMappingURL=requestScheduler.js.map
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
import { RequestCancelledError, RequestContext, ProgressInfo, runWithRequestContext } from "./requestContext";

export type Lane = "control" | "write" | "read" | "bulk" | "discovery";

export interface ScheduledRequest {
	id: string;
	name: string;
	parameters: any[];
	/** durée maximale d'exécution demandée par l'organ (ms) */
	timeoutMs?: number;
}

export interface Subscriber {
	/** identifiant du client (socket) : sert à annuler ses requêtes à la déconnexion */
	clientKey: string;
	requestId: string;
	onProgress?: (info: ProgressInfo & { state: "queued" | "running"; position?: number }) => void;
	onDone: (result: { status: "success"; data: any } | { status: "error"; error: string; code?: string }) => void;
}

interface Job {
	request: ScheduledRequest;
	lane: Lane;
	deviceKey: string | null;
	bulkKey: string | null;
	coalesceKey: string | null;
	subscribers: Subscriber[];
	enqueuedAt: number;
	context?: RequestContext;
	heartbeat?: ReturnType<typeof setInterval>;
	lastProgress?: ProgressInfo;
	startedAt?: number;
	lastEmitAt?: number;
	finished?: boolean;
}

export interface SchedulerOptions {
	maxConcurrent?: number;
	maxBulk?: number;
	maxDiscovery?: number;
	queueTimeoutMs?: number;
	/** attente maximale en file des lectures lourdes (sérialisées par automate / routeur : l'attente peut être longue) */
	bulkQueueTimeoutMs?: number;
	heartbeatMs?: number;
	/** durée d'exécution maximale, même si la requête progresse encore */
	maxRunMs?: number;
	defaultTimeouts?: Partial<Record<Lane, number>>;
}

const LANE_PRIORITY: Lane[] = ["write", "read", "bulk", "discovery"];

const METHOD_LANES: Record<string, Lane> = {
	writeProperty: "write",
	discoverDevices: "discovery",
	_getDeviceObjectList: "bulk",
	getItemListByFragment: "bulk",
	_getObjectDetail: "bulk",
};

/** lectures sans effet de bord : une requête identique en cours peut être partagée */
const COALESCABLE = new Set(["_getDeviceObjectList", "getItemListByFragment", "_getObjectDetail", "_getPropertyValue", "getDeviceId", "pingDevice", "getPointStatus"]);

export function laneOf(name: string): Lane {
	return METHOD_LANES[name] || "read";
}

/** Clé de l'automate visé, déduite des paramètres (IDevice, IWriteRequest ou adresse). */
export function deviceKeyOf(parameters: any[]): string | null {
	const first = parameters?.[0];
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
export function bulkKeyOf(parameters: any[]): string | null {
	const first = parameters?.[0];
	if (first && typeof first === "object" && typeof first.address === "string") {
		const hasSadr = first.SADR && typeof first.SADR === "object" && Object.keys(first.SADR).length > 0;
		if (hasSadr) return `router:${first.address}`;
	}
	return deviceKeyOf(parameters);
}

export class RequestScheduler {
	private readonly queues: Record<Lane, Job[]> = { control: [], write: [], read: [], bulk: [], discovery: [] };
	private readonly running = new Set<Job>();
	private readonly bySubscriber = new Map<string, Job>(); // `${clientKey}|${requestId}` -> job
	private readonly byCoalesceKey = new Map<string, Job>();
	private readonly options: Required<Omit<SchedulerOptions, "defaultTimeouts">> & { defaultTimeouts: Record<Lane, number> };
	private queueBeat: ReturnType<typeof setInterval> | null = null;

	constructor(
		private readonly execute: (name: string, parameters: any[]) => Promise<any>,
		options: SchedulerOptions = {},
	) {
		this.options = {
			maxConcurrent: options.maxConcurrent ?? 24,
			maxBulk: options.maxBulk ?? 4,
			maxDiscovery: options.maxDiscovery ?? 2,
			queueTimeoutMs: options.queueTimeoutMs ?? 5 * 60 * 1000,
			bulkQueueTimeoutMs: options.bulkQueueTimeoutMs ?? 60 * 60 * 1000,
			heartbeatMs: options.heartbeatMs ?? 10 * 1000,
			maxRunMs: options.maxRunMs ?? 2 * 60 * 60 * 1000,
			defaultTimeouts: {
				control: 30 * 1000,
				write: 30 * 1000,
				read: 2 * 60 * 1000,
				bulk: 15 * 60 * 1000,
				discovery: 5 * 60 * 1000,
				...(options.defaultTimeouts || {}),
			},
		};
	}

	/** Ajoute une requête ; le résultat est rendu via subscriber.onDone. */
	submit(request: ScheduledRequest, subscriber: Subscriber, lane: Lane = laneOf(request.name)): void {
		const coalesceKey = COALESCABLE.has(request.name) ? `${request.name}|${safeStringify(request.parameters)}` : null;

		const shared = coalesceKey ? this.byCoalesceKey.get(coalesceKey) : undefined;
		if (shared && !shared.context?.cancelled) {
			shared.subscribers.push(subscriber);
			this.bySubscriber.set(subKey(subscriber), shared);
			if (shared.context) subscriber.onProgress?.({ state: "running", ...(shared.lastProgress || { stage: "running" }) });
			return;
		}

		const job: Job = { request, lane, deviceKey: deviceKeyOf(request.parameters), bulkKey: bulkKeyOf(request.parameters), coalesceKey, subscribers: [subscriber], enqueuedAt: Date.now() };
		this.bySubscriber.set(subKey(subscriber), job);
		if (coalesceKey) this.byCoalesceKey.set(coalesceKey, job);

		if (lane === "control") {
			this.start(job);
			return;
		}

		this.queues[lane].push(job);
		subscriber.onProgress?.({ state: "queued", stage: "queued", position: this.queues[lane].length });
		this.pump();
		this.syncQueueBeat();
	}

	/** Annule la requête d'un client (message explicite ou expiration côté organ). */
	cancel(clientKey: string, requestId: string, reason: RequestContext["reason"] = "cancelled"): boolean {
		const key = `${clientKey}|${requestId}`;
		const job = this.bySubscriber.get(key);
		if (!job) return false;

		const subscriber = job.subscribers.find((s) => subKey(s) === key);
		this.detach(job, key);
		subscriber?.onDone({ status: "error", error: `request ${reason}`, code: reason });

		if (job.subscribers.length === 0) this.abort(job, reason);
		return true;
	}

	/** Annule toutes les requêtes d'un client déconnecté. */
	cancelClient(clientKey: string): number {
		let count = 0;
		for (const [key, job] of Array.from(this.bySubscriber.entries())) {
			if (!key.startsWith(`${clientKey}|`)) continue;
			this.detach(job, key);
			if (job.subscribers.length === 0) this.abort(job, "disconnected");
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

	private timeoutOf(job: Job): number {
		const requested = Number(job.request.timeoutMs);
		return Number.isFinite(requested) && requested > 0 ? requested : this.options.defaultTimeouts[job.lane];
	}

	private queueTimeoutOf(job: Job): number {
		return job.lane === "bulk" ? Math.max(this.options.bulkQueueTimeoutMs, this.options.queueTimeoutMs) : this.options.queueTimeoutMs;
	}

	private detach(job: Job, key: string) {
		job.subscribers = job.subscribers.filter((s) => subKey(s) !== key);
		this.bySubscriber.delete(key);
	}

	private abort(job: Job, reason: RequestContext["reason"]) {
		if (job.context) {
			// en cours : la fonction s'arrêtera au prochain throwIfCancelled()
			job.context.cancelled = true;
			job.context.reason = reason;
			return;
		}
		// encore en file : on la retire
		const queue = this.queues[job.lane];
		const index = queue.indexOf(job);
		if (index >= 0) queue.splice(index, 1);
		if (job.coalesceKey && this.byCoalesceKey.get(job.coalesceKey) === job) this.byCoalesceKey.delete(job.coalesceKey);
		this.syncQueueBeat();
	}

	private countRunning(predicate: (job: Job) => boolean): number {
		let n = 0;
		for (const job of this.running) if (predicate(job)) n++;
		return n;
	}

	private canStart(job: Job): boolean {
		if (job.lane === "bulk") {
			if (this.countRunning((j) => j.lane === "bulk") >= this.options.maxBulk) return false;
			if (job.bulkKey && this.countRunning((j) => j.lane === "bulk" && j.bulkKey === job.bulkKey) > 0) return false;
		}
		if (job.lane === "discovery" && this.countRunning((j) => j.lane === "discovery") >= this.options.maxDiscovery) return false;
		return true;
	}

	private pump(): void {
		this.expireQueued();

		for (const lane of LANE_PRIORITY) {
			const queue = this.queues[lane];
			for (let i = 0; i < queue.length; ) {
				if (this.countRunning((j) => j.lane !== "control") >= this.options.maxConcurrent) return;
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
	private syncQueueBeat(): void {
		const hasQueued = LANE_PRIORITY.some((lane) => this.queues[lane].length > 0);
		if (hasQueued && !this.queueBeat) {
			this.queueBeat = setInterval(() => {
				this.expireQueued();
				for (const lane of LANE_PRIORITY) {
					this.queues[lane].forEach((job, index) => {
						for (const subscriber of job.subscribers) subscriber.onProgress?.({ state: "queued", stage: "queued", position: index + 1 });
					});
				}
				this.syncQueueBeat();
			}, this.options.heartbeatMs);
			this.queueBeat.unref?.();
		} else if (!hasQueued && this.queueBeat) {
			clearInterval(this.queueBeat);
			this.queueBeat = null;
		}
	}

	private expireQueued(): void {
		const now = Date.now();
		for (const lane of LANE_PRIORITY) {
			const queue = this.queues[lane];
			for (const job of queue.filter((j) => now - j.enqueuedAt > this.queueTimeoutOf(j))) {
				queue.splice(queue.indexOf(job), 1);
				this.finish(job, { status: "error", error: `[${job.request.name}] request waited more than ${this.queueTimeoutOf(job)} ms in queue`, code: "timeout" });
			}
		}
	}

	private start(job: Job): void {
		const timeoutMs = this.timeoutOf(job);
		const startedAt = Date.now();
		const hardDeadline = startedAt + Math.max(timeoutMs, this.options.maxRunMs);
		const context: RequestContext = {
			id: job.request.id,
			name: job.request.name,
			deadline: startedAt + timeoutMs,
			cancelled: false,
			progress: (info) => {
				// la requête avance : son échéance est repoussée (dans la limite de maxRunMs) ; un pas en échec ne la repousse pas
				if (!info.failed) context.deadline = Math.min(hardDeadline, Math.max(context.deadline, Date.now() + timeoutMs));
				this.emitProgress(job, info);
			},
		};
		job.context = context;
		job.startedAt = startedAt;
		this.running.add(job);
		this.emitProgress(job, { stage: "running" });

		// battement de cœur : prouve à l'organ que la requête avance même sans étape de progression
		job.heartbeat = setInterval(() => this.emitProgress(job, job.lastProgress || { stage: "running" }, true), this.options.heartbeatMs);
		job.heartbeat.unref?.();

		// filet de sécurité : si la fonction ne vérifie jamais l'annulation, on répond quand même à l'échéance
		// (réarmé tant que l'échéance glissante a été repoussée)
		let watchdog: ReturnType<typeof setTimeout>;
		const armWatchdog = () => {
			watchdog = setTimeout(() => {
				if (job.finished) return;
				if (!context.cancelled && Date.now() < context.deadline) return armWatchdog();
				context.cancelled = true;
				context.reason = context.reason || "timeout";
				const waited = Date.now() - startedAt;
				this.finish(job, { status: "error", error: `[${job.request.name}] request timed out after ${waited} ms (no progress for ${timeoutMs} ms or more than ${this.options.maxRunMs} ms in all)`, code: "timeout" });
			}, Math.max(0, context.deadline - Date.now()) + 1000);
			watchdog.unref?.();
		};
		armWatchdog();

		runWithRequestContext(context, () => this.execute(job.request.name, job.request.parameters))
			.then((data) => this.finish(job, { status: "success", data }))
			.catch((error: any) => {
				const code = error instanceof RequestCancelledError ? error.reason : undefined;
				this.finish(job, { status: "error", error: error?.message || String(error), code });
			})
			.finally(() => clearTimeout(watchdog));
	}

	private emitProgress(job: Job, info: ProgressInfo, heartbeat = false): void {
		if (!heartbeat) {
			// limite le débit : au plus une progression toutes les 300 ms, sauf fin d'étape
			const now = Date.now();
			const last = job.lastEmitAt || 0;
			const isStepEnd = info.total !== undefined && info.done === info.total;
			const isNewStage = info.stage !== job.lastProgress?.stage;
			job.lastProgress = info;
			if (now - last < 300 && !isStepEnd && !isNewStage) return;
			job.lastEmitAt = now;
		}
		for (const subscriber of job.subscribers) subscriber.onProgress?.({ state: "running", ...info });
	}

	private finish(job: Job, result: Parameters<Subscriber["onDone"]>[0]): void {
		if (job.finished) return;
		job.finished = true;

		if (job.heartbeat) clearInterval(job.heartbeat);
		this.running.delete(job);
		if (job.coalesceKey && this.byCoalesceKey.get(job.coalesceKey) === job) this.byCoalesceKey.delete(job.coalesceKey);

		const subscribers = job.subscribers;
		job.subscribers = [];
		for (const subscriber of subscribers) {
			this.bySubscriber.delete(subKey(subscriber));
			try {
				subscriber.onDone(result);
			} catch (error) {
				/* socket fermée entre-temps */
			}
		}

		setImmediate(() => {
			this.pump();
			this.syncQueueBeat();
		});
	}
}

function subKey(subscriber: Subscriber): string {
	return `${subscriber.clientKey}|${subscriber.requestId}`;
}

function safeStringify(value: any): string {
	try {
		return JSON.stringify(value);
	} catch (error) {
		return String(Math.random()); // non sérialisable : pas de mutualisation
	}
}

/*
 * Lecture fragmentée d'Object_List (la cause des lectures « infinies ») et ordonnanceur des requêtes IPC.
 */
process.env.BACNET_PORT = process.env.BACNET_PORT_OBJECT_LIST || "47869";
process.env.BACNET_INTERFACE = "127.0.0.1";
process.env.BACNET_APDU_TIMEOUT = "800";

import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { SimDevice } from "./helpers/simulator";
import BacnetUtilities from "../utils/BacnetUtilities";
import { runWithRequestContext, RequestCancelledError, throwIfCancelled, reportProgress } from "../utils/requestContext";
import { RequestScheduler, deviceKeyOf } from "../utils/requestScheduler";

const PORT = Number(process.env.BACNET_PORT);
const sims: Record<string, SimDevice> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DEVICE = { type: 8 };

const device = (name: string) => ({ address: sims[name].cfg.address!, deviceId: sims[name].cfg.deviceId, SADR: "" }) as any;
const expectedCount = (name: string) => sims[name].objects.size + 1; // + l'objet Device lui-même

before(async () => {
	const cfgs = [
		{ key: "normal", deviceId: 801, name: "SIM-NORMAL", address: "127.0.0.4" },
		{ key: "repeat", deviceId: 802, name: "SIM-REPEAT", address: "127.0.0.5", objectListQuirks: ["noCount", "repeatLast"] as any },
		{ key: "empty", deviceId: 803, name: "SIM-EMPTY", address: "127.0.0.6", objectListQuirks: ["noCount", "emptyAfterEnd"] as any },
		{ key: "slow", deviceId: 804, name: "SIM-SLOW", address: "127.0.0.7", responseDelayMs: 150 },
		{ key: "lost", deviceId: 805, name: "SIM-LOST", address: "127.0.0.8" },
	];
	for (const { key, ...c } of cfgs) {
		const sim = new SimDevice({ ...c, port: PORT }, PORT);
		await sim.start();
		sims[key] = sim;
	}
});

after(() => {
	Object.values(sims).forEach((s) => s.stop());
	try {
		(BacnetUtilities as any).getClient().close();
	} catch (e) {
		/* ignore */
	}
});

describe("Object_List lu par index", () => {
	test("utilise la longueur (index 0) puis lit exactement N éléments, avec progression", async () => {
		const progress: any[] = [];
		const items = await runWithRequestContext({ id: "t1", name: "getItemListByFragment", deadline: Date.now() + 30000, cancelled: false, progress: (p) => progress.push(p) }, () =>
			BacnetUtilities.getItemListByFragment(device("normal"), { ...DEVICE, instance: 801 }),
		);
		assert.equal(items.length, expectedCount("normal"));
		const last = progress[progress.length - 1];
		assert.equal(last.stage, "objectList");
		assert.equal(last.done, last.total);
		assert.equal(last.total, expectedCount("normal"));
	});

	test("éléments demandés par lots, lots réduits puis abandonnés si l'automate refuse", async () => {
		const LENGTH = 60;
		const utils = BacnetUtilities as any;
		const item = (index: number) => ({ type: 12, value: { type: 0, instance: index } });
		const run = async (maxBatch: number, answer: (index: number) => any = (index) => ({ id: 76, index, value: [item(index)] })) => {
			const calls = { batches: [] as number[], single: 0 };
			const originals = { rpm: utils.readPropertyMultiple, rp: utils.readProperty, support: utils.deviceSupportsRpm };
			utils.deviceSupportsRpm = async () => true;
			utils.readPropertyMultiple = async (_a: string, _s: any, [{ properties }]: any[]) => {
				calls.batches.push(properties.length);
				if (properties.length > maxBatch) throw new Error("BacnetAbort - Reason:4");
				return { values: [{ values: properties.map((p: any) => answer(p.index)) }] };
			};
			utils.readProperty = async (_a: string, _s: any, _o: any, _p: any, { arrayIndex }: any) => {
				if (arrayIndex === 0) return { values: [{ value: LENGTH }] };
				calls.single++;
				return { values: [item(arrayIndex)] };
			};
			try {
				const list = await BacnetUtilities.getItemListByFragment({ address: "10.0.0.1", deviceId: 1 } as any, { type: 8, instance: 1 });
				assert.deepEqual(list.map((o: any) => o.value.instance), Array.from({ length: LENGTH }, (_, i) => i + 1), "liste complète et dans l'ordre");
			} finally {
				Object.assign(utils, { readPropertyMultiple: originals.rpm, readProperty: originals.rp, deviceSupportsRpm: originals.support });
			}
			return calls;
		};
		assert.deepEqual(await run(25), { batches: [25, 25, 10], single: 0 });
		assert.deepEqual(await run(8), { batches: [25, 8, 8, 8, 8, 8, 8, 8, 4], single: 0 });
		assert.deepEqual(await run(1), { batches: [25, 8], single: LENGTH });
		// un élément en erreur dans le lot : relu seul
		const holes = await run(25, (index) => (index === 7 ? { id: 76, index, value: [{ type: 105, value: { errorClass: 2, errorCode: 42 } }] } : { id: 76, index, value: [item(index)] }));
		assert.equal(holes.single, 1);
		// index ignoré par l'automate (il renvoie toute la liste) : lecture un par un
		const ignored = await run(25, () => ({ id: 76, index: 4294967295, value: [item(1), item(2)] }));
		assert.equal(ignored.single, LENGTH);
	});

	test("se termine quand l'automate répète le dernier élément au lieu d'une erreur (boucle infinie auparavant)", async () => {
		const t0 = Date.now();
		const items = await BacnetUtilities.getItemListByFragment(device("repeat"), { ...DEVICE, instance: 802 });
		assert.equal(items.length, expectedCount("repeat"));
		assert.ok(Date.now() - t0 < 10000);
	});

	test("se termine quand l'automate renvoie une liste vide après le dernier élément", async () => {
		const items = await BacnetUtilities.getItemListByFragment(device("empty"), { ...DEVICE, instance: 803 });
		assert.equal(items.length, expectedCount("empty"));
	});

	test("_getDeviceObjectList filtre par type, même en mode fragmenté", async () => {
		const analog = await BacnetUtilities._getDeviceObjectList(device("repeat"), [0, 1, 2], true);
		const expected = Array.from(sims.repeat.objects.values()).filter((o) => [0, 1, 2].includes(o.type)).length;
		assert.equal(analog.length, expected);
	});

	test("s'interrompt à l'échéance de la requête", async () => {
		await assert.rejects(
			runWithRequestContext({ id: "t2", name: "getItemListByFragment", deadline: Date.now() + 200, cancelled: false }, () => BacnetUtilities.getItemListByFragment(device("slow"), { ...DEVICE, instance: 804 })),
			(error: any) => error instanceof RequestCancelledError && error.reason === "timeout",
		);
	});
});

describe("ordonnanceur des requêtes", () => {
	const done = () => {
		let resolve!: (v: any) => void;
		const promise = new Promise<any>((r) => (resolve = r));
		return { promise, resolve };
	};

	test("priorité : une écriture passe devant les lectures lourdes en attente", async () => {
		const order: string[] = [];
		const scheduler = new RequestScheduler(
			async (name) => {
				order.push(name);
				await sleep(30);
			},
			{ maxConcurrent: 1 },
		);
		const results = [done(), done(), done()];
		scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, [1]] }, { clientKey: "c", requestId: "1", onDone: results[0].resolve });
		scheduler.submit({ id: "2", name: "_getObjectDetail", parameters: [{ address: "b" }, [2]] }, { clientKey: "c", requestId: "2", onDone: results[1].resolve });
		scheduler.submit({ id: "3", name: "writeProperty", parameters: [{ address: "c" }] }, { clientKey: "c", requestId: "3", onDone: results[2].resolve });
		await Promise.all(results.map((r) => r.promise));
		assert.deepEqual(order, ["_getObjectDetail", "writeProperty", "_getObjectDetail"]);
	});

	test("une seule lecture lourde à la fois par automate, les lectures courtes ne sont pas bloquées", async () => {
		const running = new Map<string, number>();
		let maxSameDevice = 0;
		let readDuringBulk = false;
		const scheduler = new RequestScheduler(async (name, params) => {
			const key = `${name}|${deviceKeyOf(params)}`;
			if (name === "_getChildrenNewValue" && (running.get(`_getDeviceObjectList|${deviceKeyOf(params)}`) || 0) > 0) readDuringBulk = true;
			running.set(key, (running.get(key) || 0) + 1);
			maxSameDevice = Math.max(maxSameDevice, running.get(`_getDeviceObjectList|a|`) || 0);
			await sleep(50);
			running.set(key, running.get(key)! - 1);
		});
		const results = [done(), done(), done()];
		scheduler.submit({ id: "1", name: "_getDeviceObjectList", parameters: [{ address: "a" }, [0]] }, { clientKey: "c", requestId: "1", onDone: results[0].resolve });
		scheduler.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "a" }, [1]] }, { clientKey: "c", requestId: "2", onDone: results[1].resolve });
		scheduler.submit({ id: "3", name: "_getChildrenNewValue", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "3", onDone: results[2].resolve });
		await Promise.all(results.map((r) => r.promise));
		assert.equal(maxSameDevice, 1);
		assert.ok(readDuringBulk, "la supervision doit pouvoir lire pendant une lecture de liste d'objets");
	});

	test("automates MS/TP derrière un même routeur : une seule lecture lourde à la fois", async () => {
		let running = 0;
		let max = 0;
		const scheduler = new RequestScheduler(async () => {
			running++;
			max = Math.max(max, running);
			await sleep(40);
			running--;
		});
		const results = [done(), done(), done()];
		[1, 2, 3].forEach((adr, i) =>
			scheduler.submit({ id: String(i), name: "_getDeviceObjectList", parameters: [{ address: "10.0.0.9", SADR: { net: 5, adr: [adr] } }, [0]] }, { clientKey: "c", requestId: String(i), onDone: results[i].resolve }),
		);
		await Promise.all(results.map((r) => r.promise));
		assert.equal(max, 1);
	});

	test("mutualise deux lectures identiques en cours", async () => {
		let calls = 0;
		const scheduler = new RequestScheduler(async () => {
			calls++;
			await sleep(30);
			return 42;
		});
		const a = done();
		const b = done();
		const params = [{ address: "x" }, [0, 1]];
		scheduler.submit({ id: "1", name: "_getDeviceObjectList", parameters: params }, { clientKey: "org1", requestId: "1", onDone: a.resolve });
		scheduler.submit({ id: "2", name: "_getDeviceObjectList", parameters: params }, { clientKey: "org2", requestId: "2", onDone: b.resolve });
		assert.deepEqual(await a.promise, { status: "success", data: 42 });
		assert.deepEqual(await b.promise, { status: "success", data: 42 });
		assert.equal(calls, 1);
	});

	test("échéance : une fonction qui ne rend jamais la main reçoit quand même une réponse", async () => {
		const scheduler = new RequestScheduler(() => new Promise(() => undefined));
		const r = done();
		scheduler.submit({ id: "1", name: "pingDevice", parameters: ["h"], timeoutMs: 200 }, { clientKey: "c", requestId: "1", onDone: r.resolve });
		const result = await r.promise;
		assert.equal(result.status, "error");
		assert.equal(result.code, "timeout");
	});

	test("annulation et déconnexion : la boucle s'arrête au prochain point de contrôle", async () => {
		let iterations = 0;
		const scheduler = new RequestScheduler(async () => {
			for (;;) {
				throwIfCancelled();
				iterations++;
				reportProgress({ stage: "loop", done: iterations });
				await sleep(10);
			}
		});
		const r = done();
		const progress: any[] = [];
		scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "z" }, []] }, { clientKey: "org", requestId: "1", onDone: r.resolve, onProgress: (p) => progress.push(p) });
		await sleep(60);
		assert.equal(scheduler.cancelClient("org"), 1);
		const before = iterations;
		await sleep(60);
		assert.ok(iterations - before <= 1, "la boucle doit s'arrêter");
		assert.ok(progress.some((p) => p.state === "running"));
	});

	test("battement de cœur pendant une exécution longue", async () => {
		const scheduler = new RequestScheduler(() => sleep(250), { heartbeatMs: 50 });
		const r = done();
		const progress: any[] = [];
		scheduler.submit({ id: "1", name: "pingDevice", parameters: ["h"] }, { clientKey: "c", requestId: "1", onDone: r.resolve, onProgress: (p) => progress.push(p) });
		await r.promise;
		assert.ok(progress.length >= 3, `battements reçus : ${progress.length}`);
	});

	test("battement de cœur pendant l'attente en file", async () => {
		const scheduler = new RequestScheduler(() => sleep(260), { maxConcurrent: 1, heartbeatMs: 50 });
		const first = done();
		const second = done();
		const progress: any[] = [];
		scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "1", onDone: first.resolve });
		scheduler.submit({ id: "2", name: "_getObjectDetail", parameters: [{ address: "b" }, []] }, { clientKey: "c", requestId: "2", onDone: second.resolve, onProgress: (p) => progress.push(p) });
		await first.promise;
		const queued = progress.filter((p) => p.state === "queued");
		assert.ok(queued.length >= 3, `signaux reçus en file : ${queued.length}`);
		await second.promise;
	});

	test("échéance glissante : une requête qui progresse n'expire pas, une requête muette si", async () => {
		const scheduler = new RequestScheduler(
			async () => {
				for (let i = 0; i < 8; i++) {
					throwIfCancelled();
					reportProgress({ stage: "objectList", done: i, total: 8 });
					await sleep(60);
				}
				return "fini";
			},
			{ maxRunMs: 5000 },
		);
		const r = done();
		// 8 × 60 ms = 480 ms > échéance de 200 ms, mais chaque étape la repousse
		scheduler.submit({ id: "1", name: "_getDeviceObjectList", parameters: [{ address: "a" }, []], timeoutMs: 200 }, { clientKey: "c", requestId: "1", onDone: r.resolve });
		assert.deepEqual(await r.promise, { status: "success", data: "fini" });

		const capped = new RequestScheduler(
			async () => {
				for (;;) {
					throwIfCancelled();
					reportProgress({ stage: "objectList" });
					await sleep(40);
				}
			},
			{ maxRunMs: 300 },
		);
		const c = done();
		const t0 = Date.now();
		capped.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "b" }, []], timeoutMs: 100 }, { clientKey: "c", requestId: "2", onDone: c.resolve });
		const result = await c.promise;
		assert.equal(result.code, "timeout");
		assert.ok(Date.now() - t0 < 1500, "plafond maxRunMs respecté");
	});

	test("un pas en échec ne repousse pas l'échéance (automate perdu : la requête expire)", async () => {
		const scheduler = new RequestScheduler(
			async () => {
				for (;;) {
					throwIfCancelled();
					reportProgress({ stage: "objectDetail", failed: true });
					await sleep(30);
				}
			},
			{ maxRunMs: 5000 },
		);
		const r = done();
		const t0 = Date.now();
		scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []], timeoutMs: 150 }, { clientKey: "c", requestId: "1", onDone: r.resolve });
		const result = await r.promise;
		assert.equal(result.code, "timeout");
		assert.ok(Date.now() - t0 < 1000, `expirée après ${Date.now() - t0} ms`);
	});

	test("lectures lourdes : leur attente en file a sa propre limite, plus longue", async () => {
		const scheduler = new RequestScheduler(() => sleep(250), { queueTimeoutMs: 80, bulkQueueTimeoutMs: 5000, heartbeatMs: 20 });
		const first = done();
		const second = done();
		// même automate : la seconde attend la première (250 ms), bien au-delà de queueTimeoutMs
		scheduler.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "1", onDone: first.resolve });
		scheduler.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "2", onDone: second.resolve });
		assert.equal((await first.promise).status, "success");
		assert.equal((await second.promise).status, "success");

		const strict = new RequestScheduler(() => sleep(250), { queueTimeoutMs: 80, bulkQueueTimeoutMs: 80, heartbeatMs: 20 });
		const a = done();
		const b = done();
		strict.submit({ id: "1", name: "_getObjectDetail", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "1", onDone: a.resolve });
		strict.submit({ id: "2", name: "_getDeviceObjectList", parameters: [{ address: "a" }, []] }, { clientKey: "c", requestId: "2", onDone: b.resolve });
		assert.equal((await b.promise).code, "timeout");
		await a.promise;
	});
});

describe("détail des objets : objets illisibles et automate perdu", () => {
	test("un paquet entièrement illisible est sauté, les autres objets sont rendus (avant : toute la lecture échouait)", async () => {
		const real = Array.from(sims.normal.objects.values()).map((o) => ({ type: o.type, instance: o.instance }));
		const unknown = Array.from({ length: 10 }, (_, i) => ({ type: 0, instance: 90000 + i }));
		// le simulateur répond objet par objet ; on simule un automate qui rejette tout le paquet
		const utils = BacnetUtilities as any;
		const rpm = utils._getObjectDetailWithReadPropertyMultiple;
		utils._getObjectDetailWithReadPropertyMultiple = async function (dev: any, objects: any[], skip: boolean) {
			if (objects.some((o) => o.instance >= 90000)) throw new Error("reject:whole packet");
			return rpm.call(this, dev, objects, skip);
		};
		try {
			const details = await BacnetUtilities._getObjectDetail(device("normal"), [...unknown, ...real]);
			assert.deepEqual(details.map((d: any) => d.instance).sort(), real.map((o) => o.instance).sort());
		} finally {
			utils._getObjectDetailWithReadPropertyMultiple = rpm;
		}
	});

	test("automate perdu en cours de lecture : arrêt rapide avec « Device is not available »", async () => {
		const objects = Array.from(sims.lost.objects.values()).map((o) => ({ type: o.type, instance: o.instance }));
		// assez d'objets pour plusieurs paquets
		const many = Array.from({ length: 6 }, () => objects).flat();
		let stopped = false;
		const t0 = Date.now();
		await assert.rejects(
			runWithRequestContext(
				{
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
				},
				() => BacnetUtilities._getObjectDetail(device("lost"), many),
			),
			/Device is not available/,
		);
		assert.ok(stopped, "l'automate a bien été arrêté pendant la lecture");
		assert.ok(Date.now() - t0 < 30000, `arrêt après ${Date.now() - t0} ms`);
	});
});

/*
 * Tests d'intégration contre des automates BACnet simulés (UDP en boucle locale, Linux : 127.0.0.x).
 * Verrouillent les correctifs : routage des notifications COV, découverte rapide, sonde sans
 * deviceId, type REAL des consignes analogiques, détection RPM via Protocol_Services_Supported.
 */
process.env.BACNET_PORT = process.env.BACNET_PORT || "47868";
process.env.BACNET_INTERFACE = "127.0.0.1";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { SimDevice } from "./helpers/simulator";
import BacnetUtilities from "../utils/BacnetUtilities";
import { SpinalCov } from "../utils/cov";

const PORT = Number(process.env.BACNET_PORT);
const sims: SimDevice[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
	const cfgs = [
		{ deviceId: 701, name: "SIM-A", address: "127.0.0.2", segmentation: 3 }, // RPM supporté, sans segmentation
		{ deviceId: 702, name: "SIM-MUET", address: "127.0.0.3", answerWhoIs: false },
	];
	for (const c of cfgs) {
		const s = new SimDevice({ ...c, port: PORT }, PORT);
		await s.start();
		sims.push(s);
	}
});

after(() => {
	sims.forEach((s) => s.stop());
	try {
		(BacnetUtilities as any).getClient().close();
	} catch (e) {
		/* ignore */
	}
});

test("découverte unicast : fin anticipée et sonde sans deviceId", async () => {
	const t0 = Date.now();
	const devices = await BacnetUtilities.discoverDevices({ mode: "unicast", ips: [{ id: 1, address: "127.0.0.2" }, { id: 2, address: "127.0.0.3" }] });
	assert.ok(Date.now() - t0 < 8000, "la découverte ne doit plus attendre 15 s");
	assert.deepEqual(devices.map((d) => d.deviceId).sort(), [701, 702]);
});

test("écriture d'une consigne analogique en REAL (pas d'entier tronqué)", async () => {
	await BacnetUtilities.writeProperty({ address: "127.0.0.2", deviceId: 701, objectId: { type: 2, instance: 1 }, value: 21.5, id: 1, priority: 8 } as any);
	const last = sims[0].writes[sims[0].writes.length - 1];
	assert.equal(last.tag, 4);
	assert.equal(last.value, 21.5);
	assert.equal(sims[0].writes.length, 1, "aucune tentative refusée avant le bon type");
});

test("RPM utilisé d'après Protocol_Services_Supported, sans lecture de disponibilité par paquet", async () => {
	const counts = { rp: 0, rpm: 0 };
	sims[0].client.on("readProperty", () => counts.rp++);
	sims[0].client.on("readPropertyMultiple", () => counts.rpm++);
	const objects = Array.from(sims[0].objects.values()).map((o) => ({ type: o.type, instance: o.instance }));
	const details = await BacnetUtilities._getObjectDetail({ address: "127.0.0.2", deviceId: 701, SADR: "" } as any, objects);
	assert.equal(details.length, objects.length);
	assert.equal(counts.rpm, 1);
	// disponibilité + services supportés, et une relecture du nom pour le seul objet sans nom du simulateur
	assert.ok(counts.rp <= 3, `trop de ReadProperty : ${counts.rp}`);
});

test("COV : les changements sont transmis au client abonné, identifiant entier, durée de vie finie", async () => {
	const received: string[] = [];
	const ipc = { server: { emit: (_s: any, _ev: string, d: any) => received.push(`${d.eventName}:${d.key}`) } };
	SpinalCov.getInstance().emit("message", { data: { eventName: "subscribe", data: [{ ip: "127.0.0.2", object: { type: 0, instance: 1 } }] }, ipc, socket: { socketId: "test" } });
	await sleep(1500);
	assert.ok(received.includes("subscribed:127.0.0.2_0_1"));
	assert.ok(received.some((r) => r === "changed:127.0.0.2_0_1"), "au moins une notification COV transmise");
	const sub = sims[0].subs[0];
	assert.ok(sub.processId > 0, "identifiant d'abonné entier non nul");
	assert.ok(Number.isFinite(sub.expires), "durée de vie finie");
});

test("relâche d'une commande : NULL à la priorité demandée, y compris sur un point tout ou rien", async () => {
	const targets = [
		{ objectId: { type: 4, instance: 1 }, value: 0 },
		{ objectId: { type: 1, instance: 1 }, value: 60 },
		{ objectId: { type: 19, instance: 1 }, value: 3 },
	];
	for (const { objectId, value } of targets) {
		const request = { address: "127.0.0.2", deviceId: 701, objectId, id: 1, priority: 8 };
		const object: any = sims[0].objects.get(`${objectId.type}:${objectId.instance}`);
		await BacnetUtilities.writeProperty({ ...request, value } as any);
		assert.equal(object.priorityArray[7], value);
		// la valeur est ignorée : le graphe ne transporte pas null
		await BacnetUtilities.writeProperty({ ...request, value: 0, release: true } as any);
		assert.equal(object.priorityArray[7], null, `objet ${objectId.type}:${objectId.instance} non relâché`);
	}
});

test("écriture refusée par une entrée : la raison est « lecture seule », pas le type du dernier essai", async () => {
	const request = { address: "127.0.0.2", deviceId: 701, objectId: { type: 0, instance: 2 }, value: 20, id: 1, priority: 8 };
	await assert.rejects(BacnetUtilities.writeProperty(request as any), /Class:2 - Code:40/);
});

test("état réel d'un point : Status_Flags, fiabilité et libellés, avec et sans ReadPropertyMultiple", async () => {
	const ai: any = sims[0].objects.get("0:1");
	Object.assign(ai, { overridden: true, fault: true });
	const device = { address: "127.0.0.2", deviceId: 701, SADR: "" } as any;
	const objects = [{ type: 0, instance: 1 }, { type: 4, instance: 1 }, { type: 19, instance: 1 }, { type: 0, instance: 999 }];
	const check = (results: any[]) => {
		const [a, b, m, unknown] = results;
		assert.deepEqual(a.flags, { inAlarm: false, fault: true, overridden: true, outOfService: false });
		assert.equal(a.reliability, 7);
		assert.equal(a.activeText, undefined);
		assert.deepEqual(b.flags, { inAlarm: false, fault: false, overridden: false, outOfService: false });
		assert.equal(b.activeText, "Marche");
		assert.equal(b.inactiveText, "Arrêt");
		assert.ok(m.stateText.length >= 2, "libellés du multi-états");
		assert.ok(unknown.error, "objet inconnu signalé, sans faire échouer les autres");
		assert.equal(unknown.flags, undefined);
	};
	try {
		check(await BacnetUtilities.getPointStatus(device, objects, { texts: true }));
		(BacnetUtilities as any)._setCachedCapability("rpm", device, false);
		check(await BacnetUtilities.getPointStatus(device, objects, { texts: true }));
	} finally {
		(BacnetUtilities as any)._setCachedCapability("rpm", device, true);
		Object.assign(ai, { overridden: false, fault: false });
	}
});

test("état et valeur lus ensemble, avec et sans ReadPropertyMultiple", async () => {
	const device = { address: "127.0.0.2", deviceId: 701, SADR: "" } as any;
	const objects = [{ type: 3, instance: 1 }, { type: 0, instance: 2 }, { type: 19, instance: 1 }];
	const check = ([bi, ai, mv]: any[]) => {
		assert.equal(bi.value, false);
		assert.equal(bi.flags.inAlarm, true);
		assert.equal(ai.value, 18.5);
		assert.equal(mv.value, 2);
	};
	try {
		check(await BacnetUtilities.getPointStatus(device, objects, { values: true }));
		(BacnetUtilities as any)._setCachedCapability("rpm", device, false);
		check(await BacnetUtilities.getPointStatus(device, objects, { values: true }));
	} finally {
		(BacnetUtilities as any)._setCachedCapability("rpm", device, true);
	}
	const [plain] = await BacnetUtilities.getPointStatus(device, objects);
	assert.equal(plain.value, undefined, "valeur seulement sur demande");
});

test("arrêt du service : les abonnements COV restants sont annulés auprès de l'automate", async () => {
	const cov: any = SpinalCov.getInstance();
	const ipc = { server: { emit: () => undefined } };
	cov.emit("message", { data: { eventName: "subscribe", data: [{ ip: "127.0.0.2", object: { type: 0, instance: 2 } }] }, ipc, socket: { socketId: "stop" } });
	await sleep(300);
	assert.ok(sims[0].subs.some((s) => s.objectKey === "0:2"), "abonnement en place");
	const { total, cancelled } = await cov.cancelAll(1000);
	assert.ok(total >= 1);
	assert.equal(cancelled, total);
	assert.equal(sims[0].subs.length, 0, "plus aucun abonnement dans l'automate");
	assert.equal(cov.renewalTimers.size, 0, "plus de renouvellement");
});

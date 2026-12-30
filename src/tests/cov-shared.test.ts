/*
 * COV avec plusieurs organs connectés au même service (un seul programme BACnet par machine).
 * Un organ qui se désabonne ou se déconnecte ne doit pas couper les notifications des autres.
 */
process.env.BACNET_PORT = process.env.BACNET_PORT_COV_SHARED || "47873"; // port et adresse propres à ce fichier (les fichiers de test tournent en parallèle)
process.env.BACNET_INTERFACE = "127.0.0.1";

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { SimDevice } from "./helpers/simulator";
import BacnetUtilities from "../utils/BacnetUtilities";
import { SpinalCov } from "../utils/cov";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const point = (instance: number, ip = "127.0.0.9") => ({ ip, object: { type: 0, instance } });

/** instance isolée de SpinalCov, sans BACnet : demandes envoyées à l'automate et événements reçus par organ */
function fakeCov() {
	const cov: any = SpinalCov.getInstance();
	const bacnet: string[] = [];
	const received: Record<string, string[]> = {};
	cov.monitoredToSocketMap = new Map();
	cov.monitoredSubscriptions = new Map();
	cov.renewalTimers = new Map();
	cov._listenChangeEvent = () => undefined;
	cov._sendSubscribeRequestToBacnet = async (_c: any, ip: string, o: any, cancel = false) => bacnet.push(`${cancel ? "annule" : "abonne"} ${ip}_${o.type}_${o.instance}`);
	cov.ipc = { server: { emit: (s: any, _ev: string, d: any) => (received[s.socketId] = received[s.socketId] || []).push(`${d.eventName}:${d.key}`) } };
	const change = (key: string) => cov._sendEvent({ key, eventName: "changed" });
	return { cov, bacnet, received, change };
}

test("deux organs sur le même point : un seul enregistrement chacun, même s'il se réabonne", async () => {
	const { cov, received, change } = fakeCov();
	const A = { socketId: "A" };
	const B = { socketId: "B" };
	await cov._subscribeToList([point(1)], A);
	await cov._subscribeToList([point(1)], B);
	await cov._subscribeToList([point(1)], A); // réabonnement (redémarrage de la supervision)
	assert.equal(cov.monitoredToSocketMap.get("127.0.0.9_0_1").length, 2);
	change("127.0.0.9_0_1");
	assert.deepEqual(received.A.filter((e: string) => e.startsWith("changed")), ["changed:127.0.0.9_0_1"], "pas de notification en double");
	assert.deepEqual(received.B.filter((e: string) => e.startsWith("changed")), ["changed:127.0.0.9_0_1"]);
});

test("désabonnement d'un organ : l'abonnement auprès de l'automate reste pour l'autre, annulé avec le dernier", async () => {
	const { cov, bacnet, received, change } = fakeCov();
	const A = { socketId: "A" };
	const B = { socketId: "B" };
	await cov._subscribeToList([point(1)], A);
	await cov._subscribeToList([point(1)], B);
	bacnet.length = 0;

	await cov._unsubscribeFromList([point(1)], A);
	assert.deepEqual(bacnet, [], "aucune annulation envoyée à l'automate");
	assert.ok(received.A.includes("unsubscribed:127.0.0.9_0_1"));
	assert.ok(cov.monitoredSubscriptions.has("127.0.0.9_0_1"), "abonnement conservé (renouvellement)");
	change("127.0.0.9_0_1");
	assert.ok(!received.A.includes("changed:127.0.0.9_0_1"), "A ne reçoit plus rien");
	assert.ok(received.B.includes("changed:127.0.0.9_0_1"), "B reçoit toujours");

	await cov._unsubscribeFromList([point(1)], B);
	assert.deepEqual(bacnet, ["annule 127.0.0.9_0_1"]);
	assert.ok(!cov.monitoredSubscriptions.has("127.0.0.9_0_1"));
});

test("organ déconnecté : retiré de tous ses points ; ceux qu'il était seul à suivre sont annulés", async () => {
	const { cov, bacnet, received, change } = fakeCov();
	const A = { socketId: "A" };
	const B = { socketId: "B" };
	await cov._subscribeToList([point(1), point(2)], A);
	await cov._subscribeToList([point(1)], B);
	bacnet.length = 0;

	await cov.removeSocket(A);
	assert.deepEqual(bacnet, ["annule 127.0.0.9_0_2"]);
	assert.ok(!cov.monitoredSubscriptions.has("127.0.0.9_0_2"));
	assert.ok(!cov.renewalTimers.has("127.0.0.9_0_2"));
	assert.deepEqual(cov.monitoredToSocketMap.get("127.0.0.9_0_1"), [B]);
	received.A = [];
	change("127.0.0.9_0_1");
	change("127.0.0.9_0_2");
	assert.deepEqual(received.A, [], "plus rien vers l'organ déconnecté");
	assert.ok(received.B.includes("changed:127.0.0.9_0_1"));
	await cov.removeSocket({ socketId: "inconnu" }); // sans effet
	assert.deepEqual(bacnet, ["annule 127.0.0.9_0_2"]);
});

test("automate simulé : l'abonnement reste actif sur l'automate quand un seul des deux organs se désabonne", { skip: process.platform !== "linux" }, async () => {
	const port = Number(process.env.BACNET_PORT);
	const sim = new SimDevice({ deviceId: 704, name: "SIM-COV", address: "127.0.0.9", port } as any, port);
	await sim.start();
	try {
		const cov: any = SpinalCov.getInstance();
		delete cov._sendSubscribeRequestToBacnet; // vrais envois BACnet (remplacés par les tests précédents)
		delete cov._listenChangeEvent;
		cov.ipc = undefined; // repris du premier message reçu
		cov.monitoredToSocketMap = new Map();
		cov.monitoredSubscriptions = new Map();
		const received: Record<string, string[]> = { A: [], B: [] };
		const ipc = { server: { emit: (s: any, _ev: string, d: any) => received[s.socketId].push(`${d.eventName}:${d.key}`) } };
		const A = { socketId: "A" };
		const B = { socketId: "B" };
		cov.emit("message", { data: { eventName: "subscribe", data: [point(1)] }, ipc, socket: A });
		cov.emit("message", { data: { eventName: "subscribe", data: [point(1)] }, ipc, socket: B });
		await sleep(800);
		assert.equal(sim.subs.length, 1, "un abonnement sur l'automate");

		cov.emit("message", { data: { eventName: "unsubscribe", data: [point(1)] }, ipc, socket: A });
		await sleep(500);
		assert.ok(received.A.includes("unsubscribed:127.0.0.9_0_1"));
		assert.equal(sim.subs.length, 1, "toujours abonné pour B");

		cov.emit("message", { data: { eventName: "unsubscribe", data: [point(1)] }, ipc, socket: B });
		await sleep(500);
		assert.equal(sim.subs.length, 0, "annulé avec le dernier organ");
	} finally {
		sim.stop();
	}
});

after(() => {
	for (const t of (SpinalCov.getInstance() as any).renewalTimers.values()) clearTimeout(t);
	try {
		(BacnetUtilities as any).getClient().close();
	} catch (e) {
		/* ignore */
	}
});

test("arrêt avec un automate muet : l'attente est bornée", async () => {
	const { cov } = fakeCov();
	await cov._subscribeToList([point(1), point(2)], { socketId: "A" });
	cov._sendSubscribeRequestToBacnet = () => new Promise(() => undefined); // jamais de réponse
	const t0 = Date.now();
	const result = await cov.cancelAll(150);
	assert.ok(Date.now() - t0 < 1000);
	assert.deepEqual(result, { total: 2, cancelled: 0 });
	assert.equal(cov.monitoredSubscriptions.size, 0);
});

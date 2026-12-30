/*
 * Réponses de ~1500 octets perdues par le réseau (VPN, tunnel) : le service doit repasser à des paquets
 * de 1024 octets au lieu de conclure que l'automate ne répond pas.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import BacnetUtilities from "../utils/BacnetUtilities";

const OCTETS_1024 = 4;
const OBJECT_LIST = 76;
const PRESENT_VALUE = 85;
const DEVICE = { type: 8, instance: 1 };
type Mode = "lossy" | "offline" | "healthy";

/** client factice : en mode "lossy", seules les réponses limitées à 1024 octets arrivent */
function fakeClient(mode: Mode) {
	const sizes: Array<number | undefined> = [];
	const state = { mode };
	const answer = (options: any, callback: any) => {
		sizes.push(options?.maxApdu);
		const lost = state.mode === "offline" || (state.mode === "lossy" && options?.maxApdu !== OCTETS_1024);
		setImmediate(() => (lost ? callback(new Error("ERR_TIMEOUT")) : callback(null, { values: [] })));
	};
	return {
		sizes,
		state,
		readProperty: (_a: string, _s: any, _o: any, _p: any, options: any, callback: any) => answer(options, callback),
		readPropertyMultiple: (_a: string, _s: any, _r: any, ...rest: any[]) => answer(rest.length > 1 ? rest[0] : undefined, rest[rest.length - 1]),
	};
}

async function withClient(mode: Mode, run: (client: ReturnType<typeof fakeClient>) => Promise<void>) {
	const client = fakeClient(mode);
	const getClient = mock.method(BacnetUtilities, "getClient", () => client);
	(BacnetUtilities as any)._packetLimits.clear();
	try {
		await run(client);
	} finally {
		getClient.mock.restore();
		(BacnetUtilities as any)._packetLimits.clear();
	}
}

const detail = (count: number) => Array.from({ length: count }, (_, instance) => ({ objectId: { type: 0, instance }, properties: [77, PRESENT_VALUE, 28, 79, 117, 65, 69, 4].map((id) => ({ id })) }));
const values = (count: number) => Array.from({ length: count }, (_, instance) => ({ objectId: { type: 0, instance }, properties: [{ id: PRESENT_VALUE }] }));

test("liste d'objets perdue : relue en 1024 octets, puis limite retenue pour cet automate seulement", async () => {
	await withClient("lossy", async (client) => {
		await BacnetUtilities.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST);
		assert.deepEqual(client.sizes, [undefined, OCTETS_1024]);

		await BacnetUtilities.readPropertyMultiple("10.0.0.1", "", detail(10));
		await BacnetUtilities.readPropertyMultiple("10.0.0.1", null, values(50));
		assert.deepEqual(client.sizes.slice(2), [OCTETS_1024, OCTETS_1024], "plus de délai perdu ensuite");

		assert.deepEqual(BacnetUtilities.reducedPacketDevices(), [{ address: "10.0.0.1", maxBytes: 1024 }], "signalé dans la santé du service");

		await BacnetUtilities.readPropertyMultiple("10.0.0.2", "", detail(10));
		assert.deepEqual(client.sizes.slice(4), [undefined, OCTETS_1024], "un autre automate est jugé séparément");
	});
});

test("automates derrière un même routeur : limite propre à chaque adresse SADR", async () => {
	await withClient("lossy", async (client) => {
		await BacnetUtilities.readProperty("10.0.0.1", { net: 5, adr: [1] }, DEVICE, OBJECT_LIST);
		await BacnetUtilities.readProperty("10.0.0.1", { net: 5, adr: [2] }, DEVICE, OBJECT_LIST);
		assert.deepEqual(client.sizes, [undefined, OCTETS_1024, undefined, OCTETS_1024]);
	});
});

test("réseau sain : paquets de taille normale", async () => {
	await withClient("healthy", async (client) => {
		await BacnetUtilities.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST);
		await BacnetUtilities.readPropertyMultiple("10.0.0.1", "", detail(10));
		assert.deepEqual(client.sizes, [undefined, undefined]);
	});
});

test("petites lectures : aucun nouvel essai, un automate éteint ne ralentit pas le polling", async () => {
	await withClient("offline", async (client) => {
		await assert.rejects(BacnetUtilities.readProperty("10.0.0.1", "", DEVICE, 77), /ERR_TIMEOUT/);
		await assert.rejects(BacnetUtilities.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST, { arrayIndex: 3 }), /ERR_TIMEOUT/);
		await assert.rejects(BacnetUtilities.readPropertyMultiple("10.0.0.1", "", values(50)), /ERR_TIMEOUT/);
		assert.equal(client.sizes.length, 3);
	});
});

test("automate muet : un seul nouvel essai, pas répété à chaque lecture, et rien n'est retenu à tort", async () => {
	await withClient("offline", async (client) => {
		await assert.rejects(BacnetUtilities.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST), /ERR_TIMEOUT/);
		assert.equal(client.sizes.length, 2);
		await assert.rejects(BacnetUtilities.readPropertyMultiple("10.0.0.1", "", detail(10)), /ERR_TIMEOUT/);
		assert.equal(client.sizes.length, 3);
		client.state.mode = "healthy";
		await BacnetUtilities.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST);
		assert.equal(client.sizes[3], undefined, "taille normale au retour de l'automate");
	});
});

test("refus de l'automate (erreur BACnet) : aucun nouvel essai", async () => {
	const readProperty = mock.fn((...args: any[]) => args[5](new Error("BacnetError - Class:2 - Code:42")));
	const getClient = mock.method(BacnetUtilities, "getClient", () => ({ readProperty }));
	try {
		await assert.rejects(BacnetUtilities.readProperty("10.0.0.9", "", DEVICE, OBJECT_LIST), /Code:42/);
		assert.equal(readProperty.mock.callCount(), 1);
	} finally {
		getClient.mock.restore();
	}
});

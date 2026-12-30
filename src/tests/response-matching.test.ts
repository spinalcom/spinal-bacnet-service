/*
 * Une réponse arrivée après son délai ne doit pas être prise pour celle d'une demande plus récente qui a repris
 * son numéro (avant : variable enregistrée avec le nom de l'automate), et un nom perdu doit être relu.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import BacnetUtilities from "../utils/BacnetUtilities";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Bacnet = require("bacstack");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const services = require("bacstack/lib/services");

const ALL = 0xffffffff;
const NAME = 77;
const DEVICE = { type: 8, instance: 1 };
const POINT = { type: 3, instance: 5 };
const text = (value: string) => [{ type: 7, value }];

/** client dont les paquets envoyés sont gardés ; `ack` simule l'arrivée d'une réponse */
async function withClient(run: (client: any, ack: (service: number, body: (b: any) => void, segment?: any) => void) => Promise<void> | void) {
	const client = new Bacnet({ port: 47983, interface: "127.0.0.1", apduTimeout: 150 });
	client._transport.send = (_b: any, _o: any, _r: any, cb: any) => cb && cb();
	client._segmentAckResponse = () => undefined;
	const ack = (service: number, body: (b: any) => void, segment?: { number: number; more: boolean; from: number; to?: number }) => {
		const b = { buffer: Buffer.alloc(1400), offset: 0 };
		body(b);
		const id = Number(Object.keys(client._invokeStore)[0]);
		const type = 0x30 | (segment ? 8 | (segment.more ? 4 : 0) : 0);
		const payload = b.buffer.slice(segment?.from ?? 0, segment?.to ?? b.offset);
		const apdu = Buffer.concat([Buffer.from(segment ? [type, id, segment.number, 16, service] : [type, id, service]), payload]);
		client._handlePdu("10.0.0.1", type, apdu, 0, apdu.length, null, undefined);
	};
	try {
		await run(client, ack);
	} finally {
		client.close();
	}
}
const rp = (object: any, property: number, value: string, index = ALL) => (b: any) => services.readProperty.encodeAcknowledge(b, object, property, index, text(value));
const rpm = (...objects: Array<[any, number, string]>) => (b: any) => services.readPropertyMultiple.encodeAcknowledge(b, objects.map(([objectId, id, value]) => ({ objectId, values: [{ property: { id, index: ALL }, value: text(value) }] })));
const read = (client: any, object: any, property: number, options: any = {}) => new Promise<any>((resolve, reject) => client.readProperty("10.0.0.1", null, object, property, options, (e: any, d: any) => (e ? reject(e) : resolve(d))));
const readMany = (client: any, requests: any[]) => new Promise<any>((resolve, reject) => client.readPropertyMultiple("10.0.0.1", null, requests, (e: any, d: any) => (e ? reject(e) : resolve(d))));

test("ReadProperty : réponse d'un autre objet, d'une autre propriété ou d'un autre index ignorée", async () => {
	await withClient(async (client, ack) => {
		const point = read(client, POINT, NAME);
		ack(12, rp(DEVICE, NAME, "AUTOMATE"));
		ack(12, rp(POINT, 28, "description"));
		ack(12, rp(POINT, NAME, "élément", 3));
		ack(12, rp(POINT, NAME, "VARIABLE"));
		assert.equal((await point).values[0].value, "VARIABLE");

		const element = read(client, DEVICE, 76, { arrayIndex: 6 });
		ack(12, rp(DEVICE, 76, "5e", 5));
		ack(12, rp(DEVICE, 76, "6e", 6));
		assert.equal((await element).values[0].value, "6e");
	});
});

test("ReadProperty : seule une mauvaise réponse arrive, la demande expire au lieu de rendre une donnée fausse", async () => {
	await withClient(async (client, ack) => {
		const point = read(client, POINT, NAME);
		ack(12, rp(DEVICE, NAME, "AUTOMATE"));
		await assert.rejects(point, /ERR_TIMEOUT/);
	});
});

test("instance générique 4194303 : l'automate répond avec son propre numéro", async () => {
	await withClient(async (client, ack) => {
		const device = read(client, { type: 8, instance: 4194303 }, NAME);
		ack(12, rp({ type: 8, instance: 208 }, NAME, "AUTOMATE"));
		assert.equal((await device).values[0].value, "AUTOMATE");
	});
});

test("ReadPropertyMultiple : réponse d'un autre paquet ignorée ; groupe de propriétés ALL accepté", async () => {
	await withClient(async (client, ack) => {
		const other = { type: 3, instance: 6 };
		const values = readMany(client, [POINT, other].map((objectId) => ({ objectId, properties: [{ id: NAME }] })));
		ack(14, rpm([POINT, NAME, "faux"], [{ type: 3, instance: 99 }, NAME, "faux"]));
		ack(14, rpm([POINT, 28, "faux"], [other, 28, "faux"]));
		ack(14, rpm([POINT, NAME, "A"], [other, NAME, "B"]));
		assert.deepEqual((await values).values.map((v: any) => v.values[0].value[0].value), ["A", "B"]);

		const all = readMany(client, [{ objectId: POINT, properties: [{ id: 8 }] }]);
		ack(14, rpm([POINT, NAME, "A"]));
		assert.equal((await all).values.length, 1);
	});
});

test("réponse segmentée d'une ancienne demande : ne bloque pas l'assemblage de la bonne", async () => {
	await withClient(async (client, ack) => {
		const point = read(client, POINT, NAME);
		ack(12, rp(DEVICE, NAME, "AUTOMATE_AUTOMATE"), { number: 0, more: true, from: 0, to: 12 });
		ack(12, rp(POINT, NAME, "VARIABLE_LONGUE"), { number: 0, more: true, from: 0, to: 12 });
		ack(12, rp(POINT, NAME, "VARIABLE_LONGUE"), { number: 1, more: false, from: 12 });
		assert.equal((await point).values[0].value, "VARIABLE_LONGUE");
	});
});

/** automate factice : `answer(object, property)` rend la valeur, undefined (erreur) ou "timeout" */
async function details(count: number, answer: (instance: number, attempt: number) => string | undefined, supportsRpm = true) {
	const utilities = BacnetUtilities as any;
	const attempts = new Map<number, number>();
	const nameOf = (instance: number) => {
		const attempt = (attempts.get(instance) || 0) + 1;
		attempts.set(instance, attempt);
		return answer(instance, attempt);
	};
	const mocks = [
		mock.method(utilities, "deviceIsAvailable", async () => true),
		mock.method(utilities, "deviceSupportsRpm", async () => supportsRpm),
		mock.method(utilities, "readPropertyMultiple", async (_a: any, _s: any, requests: any[]) => ({
			values: requests
				.map(({ objectId }) => ({ objectId, name: nameOf(objectId.instance) }))
				.filter(({ name }) => name !== "absent")
				.map(({ objectId, name }) => ({ objectId, values: [{ id: NAME, value: name === undefined ? [{ type: 105, value: { errorClass: 2, errorCode: 0 } }] : text(name) }] })),
		})),
		mock.method(utilities, "readProperty", async (_a: any, _s: any, objectId: any, property: number) => {
			const name = property === NAME ? nameOf(objectId.instance) : "valeur";
			if (name === undefined || name === "absent") throw new Error("ERR_TIMEOUT");
			return { objectId, property: { id: property }, values: [{ id: property, value: text(name) }] };
		}),
	];
	try {
		const objects = Array.from({ length: count }, (_, instance) => ({ type: 3, instance }));
		const result = await utilities._getObjectDetail({ address: "10.0.0.1", deviceId: 1 }, objects);
		return { names: result.map((d: any) => d.object_name), reads: Array.from(attempts.values()).reduce((a, b) => a + b, 0) };
	} finally {
		mocks.forEach((m) => m.mock.restore());
	}
}

test("nom perdu ou objet absent de la réponse : relu", async () => {
	const { names } = await details(12, (instance, attempt) => (attempt > 1 ? `V${instance}` : instance === 3 ? undefined : instance === 7 ? "absent" : `V${instance}`));
	assert.deepEqual([...names].sort(), Array.from({ length: 12 }, (_, i) => `V${i}`).sort());
});

test("aucune relecture quand tous les noms sont là", async () => {
	assert.equal((await details(12, (instance) => `V${instance}`)).reads, 12);
});

test("noms jamais lisibles : la lecture aboutit et n'insiste pas sur un automate muet", async () => {
	const { names, reads } = await details(40, (instance) => (instance < 30 ? undefined : `V${instance}`));
	assert.equal(names.filter((n: any) => /^V/.test(n)).length, 10);
	assert.equal(reads, 40 + 3);
});

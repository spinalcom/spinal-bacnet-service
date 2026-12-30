/*
 * La confirmation d'une écriture ne dit pas quel objet elle concerne : arrivée après son délai, elle ne doit pas
 * valider une écriture plus récente. Le numéro d'une demande expirée n'est donc pas repris tout de suite.
 */
import test from "node:test";
import assert from "node:assert/strict";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Bacnet = require("bacstack");

const A = "10.0.0.1";
const B = "10.0.0.2";
const VALUE = [{ type: 4, value: 1 }];

function newClient(options: any = {}) {
	const client = new Bacnet({ port: 47984, interface: "127.0.0.1", apduTimeout: 60, ...options });
	client._transport.send = (_b: any, _o: any, _r: any, cb: any) => cb && cb();
	const write = (address: any, instance: number) => {
		const before = new Set(Object.keys(client._invokeStore));
		const done = new Promise<string>((resolve) => client.writeProperty(address, null, { type: 4, instance }, 85, VALUE, {}, (e: any) => resolve(e ? e.message : "ok")));
		const id = Number(Object.keys(client._invokeStore).find((k) => !before.has(k)));
		return { id, done };
	};
	/** confirmation d'écriture (SimpleAck, service 15) */
	const ack = (address: string, id: number) => {
		const apdu = Buffer.from([0x20, id, 15]);
		client._handlePdu(address, 0x20, apdu, 0, apdu.length, null, undefined);
	};
	return { client, write, ack };
}

test("une confirmation en retard ne valide pas une écriture plus récente", async () => {
	const { client, write, ack } = newClient();
	try {
		const late = write(A, 1);
		assert.equal(await late.done, "ERR_TIMEOUT");
		client._invokeCounter = late.id + 1; // le compteur a fait un tour complet : il propose le même numéro
		const recent = write(A, 2);
		assert.notEqual(recent.id, late.id);
		ack(A, late.id);
		assert.equal(await Promise.race([recent.done, Promise.resolve("en attente")]), "en attente");
		ack(A, recent.id);
		assert.equal(await recent.done, "ok");
	} finally {
		client.close();
	}
});

test("le numéro reste utilisable pour un autre automate, et pour le même après le délai", async () => {
	const { client, write } = newClient({ retiredInvokeIdTime: 40 });
	try {
		const late = write(A, 1);
		await late.done;
		client._invokeCounter = late.id + 1;
		const other = write(B, 1);
		assert.equal(other.id, late.id);
		await other.done;
		await new Promise((r) => setTimeout(r, 60));
		client._invokeCounter = late.id + 1;
		const again = write(A, 1);
		assert.equal(again.id, late.id);
		await again.done;
	} finally {
		client.close();
	}
});

test("même automate, adresse donnée en texte ou en objet : même mise de côté", async () => {
	const { client, write } = newClient();
	try {
		const late = write({ address: A, port: 47808 }, 1);
		await late.done;
		client._invokeCounter = late.id + 1;
		const next = write(A, 1);
		assert.notEqual(next.id, late.id);
		await next.done;
	} finally {
		client.close();
	}
});

test("tous les numéros mis de côté : le plus ancien est repris, l'écriture n'est pas bloquée", () => {
	const { client } = newClient();
	try {
		for (let id = 0; id < 256; id++) client._retireInvokeId(id, A);
		client._retiredIds.get(client._receiverKey(A)).set(77, Date.now() + 1000);
		assert.equal(client._getInvokeId(A), 77);
	} finally {
		client.close();
	}
});

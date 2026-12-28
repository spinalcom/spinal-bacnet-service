/* Découverte broadcast : toutes les interfaces quand aucune IP n'est définie, sinon l'adresse choisie. */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import BacnetUtilities from "../utils/BacnetUtilities";
import { listBroadcastTargets, usesAllInterfaces } from "../utils/broadcastTargets";

const v4 = (address: string, netmask: string, internal = false): any => ({ address, netmask, family: "IPv4", internal, mac: "", cidr: null });

test("adresse de broadcast de chaque interface ; boucle locale, IPv6 et /32 ignorés, doublons retirés", () => {
	const targets = listBroadcastTargets({
		lo: [v4("127.0.0.1", "255.0.0.0", true)],
		eth0: [v4("192.168.8.225", "255.255.252.0"), { address: "fe80::1", netmask: "ffff::", family: "IPv6", internal: false, mac: "", cidr: null, scopeid: 1 }],
		eth1: [v4("10.1.2.3", "255.255.255.128")],
		wlan0: [v4("192.168.9.10", "255.255.252.0")], // même sous-réseau que eth0
		tun0: [v4("100.64.0.5", "255.255.255.255")],
	});
	assert.deepEqual(targets.map((t) => [t.name, t.broadcast]), [["eth0", "192.168.11.255"], ["eth1", "10.1.2.127"]]);
});

test("toutes les interfaces seulement si aucune IP n'est définie", () => {
	assert.equal(usesAllInterfaces({}), true);
	assert.equal(usesAllInterfaces({ interface: "", broadcastAddress: "255.255.255.255" }), true);
	assert.equal(usesAllInterfaces({ interface: "192.168.1.5" }), false);
	assert.equal(usesAllInterfaces({ broadcastAddress: "192.168.1.255" }), false);
});

/** Who-Is réellement envoyés par la découverte, sans réseau */
async function whoIsSentBy(options: any) {
	const sent: any[] = [];
	const bacnetUtilities = BacnetUtilities as any;
	const client = { on() {}, removeListener() {}, close() {}, whoIs: (o?: any) => sent.push(o) };
	const getClient = mock.method(bacnetUtilities, "getClient", () => client);
	const resolve = mock.method(bacnetUtilities, "_resolveDiscoverClientOptions", () => options); // client partagé
	process.env.BACNET_DISCOVERY_QUIET_MS = "1";
	process.env.BACNET_DISCOVERY_MIN_WAIT_MS = "1";
	try {
		await bacnetUtilities.discoverDevices({ mode: "broadcast" });
	} finally {
		getClient.mock.restore();
		resolve.mock.restore();
		delete process.env.BACNET_DISCOVERY_QUIET_MS;
		delete process.env.BACNET_DISCOVERY_MIN_WAIT_MS;
	}
	return sent;
}

test("découverte sans IP : un Who-Is global puis un par interface", async () => {
	const expected = listBroadcastTargets().map((t) => ({ address: t.broadcast, broadcast: true }));
	assert.deepEqual(await whoIsSentBy({ broadcastAddress: "255.255.255.255" }), [undefined, ...expected]);
});

test("découverte avec une IP : un seul Who-Is, sur l'adresse choisie", async () => {
	assert.deepEqual(await whoIsSentBy({ interface: "192.168.1.5" }), [undefined]);
	assert.deepEqual(await whoIsSentBy({ broadcastAddress: "192.168.1.255" }), [undefined]);
});

test("le Who-Is d'une interface part en trame broadcast (Original-Broadcast-NPDU)", async () => {
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const Bacnet = require("bacstack");
	const receiver = createSocket("udp4");
	await new Promise<void>((r) => receiver.bind(0, "127.0.0.1", r));
	const client = new Bacnet({ port: 47871, interface: "127.0.0.1" });
	try {
		const frame = new Promise<Buffer>((r) => receiver.once("message", r));
		client.whoIs({ address: { address: "127.0.0.1", port: receiver.address().port }, broadcast: true });
		assert.equal((await frame)[1], 0x0b);
	} finally {
		client.close();
		receiver.close();
	}
});

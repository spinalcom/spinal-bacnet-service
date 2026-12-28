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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/* Découverte broadcast : toutes les interfaces quand aucune IP n'est définie, sinon l'adresse choisie. */
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const node_dgram_1 = require("node:dgram");
const BacnetUtilities_1 = __importDefault(require("../utils/BacnetUtilities"));
const broadcastTargets_1 = require("../utils/broadcastTargets");
const v4 = (address, netmask, internal = false) => ({ address, netmask, family: "IPv4", internal, mac: "", cidr: null });
(0, node_test_1.test)("adresse de broadcast de chaque interface ; boucle locale, IPv6 et /32 ignorés, doublons retirés", () => {
    const targets = (0, broadcastTargets_1.listBroadcastTargets)({
        lo: [v4("127.0.0.1", "255.0.0.0", true)],
        eth0: [v4("192.168.8.225", "255.255.252.0"), { address: "fe80::1", netmask: "ffff::", family: "IPv6", internal: false, mac: "", cidr: null, scopeid: 1 }],
        eth1: [v4("10.1.2.3", "255.255.255.128")],
        wlan0: [v4("192.168.9.10", "255.255.252.0")], // même sous-réseau que eth0
        tun0: [v4("100.64.0.5", "255.255.255.255")],
    });
    strict_1.default.deepEqual(targets.map((t) => [t.name, t.broadcast]), [["eth0", "192.168.11.255"], ["eth1", "10.1.2.127"]]);
});
(0, node_test_1.test)("toutes les interfaces seulement si aucune IP n'est définie", () => {
    strict_1.default.equal((0, broadcastTargets_1.usesAllInterfaces)({}), true);
    strict_1.default.equal((0, broadcastTargets_1.usesAllInterfaces)({ interface: "", broadcastAddress: "255.255.255.255" }), true);
    strict_1.default.equal((0, broadcastTargets_1.usesAllInterfaces)({ interface: "192.168.1.5" }), false);
    strict_1.default.equal((0, broadcastTargets_1.usesAllInterfaces)({ broadcastAddress: "192.168.1.255" }), false);
});
/** Who-Is réellement envoyés par la découverte, sans réseau */
function whoIsSentBy(options) {
    return __awaiter(this, void 0, void 0, function* () {
        const sent = [];
        const bacnetUtilities = BacnetUtilities_1.default;
        const client = { on() { }, removeListener() { }, close() { }, whoIs: (o) => sent.push(o) };
        const getClient = node_test_1.mock.method(bacnetUtilities, "getClient", () => client);
        const resolve = node_test_1.mock.method(bacnetUtilities, "_resolveDiscoverClientOptions", () => options); // client partagé
        process.env.BACNET_DISCOVERY_QUIET_MS = "1";
        process.env.BACNET_DISCOVERY_MIN_WAIT_MS = "1";
        try {
            yield bacnetUtilities.discoverDevices({ mode: "broadcast" });
        }
        finally {
            getClient.mock.restore();
            resolve.mock.restore();
            delete process.env.BACNET_DISCOVERY_QUIET_MS;
            delete process.env.BACNET_DISCOVERY_MIN_WAIT_MS;
        }
        return sent;
    });
}
(0, node_test_1.test)("découverte sans IP : un Who-Is global puis un par interface", () => __awaiter(void 0, void 0, void 0, function* () {
    const expected = (0, broadcastTargets_1.listBroadcastTargets)().map((t) => ({ address: t.broadcast, broadcast: true }));
    strict_1.default.deepEqual(yield whoIsSentBy({ broadcastAddress: "255.255.255.255" }), [undefined, ...expected]);
}));
(0, node_test_1.test)("découverte avec une IP : un seul Who-Is, sur l'adresse choisie", () => __awaiter(void 0, void 0, void 0, function* () {
    strict_1.default.deepEqual(yield whoIsSentBy({ interface: "192.168.1.5" }), [undefined]);
    strict_1.default.deepEqual(yield whoIsSentBy({ broadcastAddress: "192.168.1.255" }), [undefined]);
}));
(0, node_test_1.test)("le Who-Is d'une interface part en trame broadcast (Original-Broadcast-NPDU)", () => __awaiter(void 0, void 0, void 0, function* () {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Bacnet = require("bacstack");
    const receiver = (0, node_dgram_1.createSocket)("udp4");
    yield new Promise((r) => receiver.bind(0, "127.0.0.1", r));
    const client = new Bacnet({ port: 47871, interface: "127.0.0.1" });
    try {
        const frame = new Promise((r) => receiver.once("message", r));
        client.whoIs({ address: { address: "127.0.0.1", port: receiver.address().port }, broadcast: true });
        strict_1.default.equal((yield frame)[1], 0x0b);
    }
    finally {
        client.close();
        receiver.close();
    }
}));
//# sourceMappingURL=broadcast-targets.test.js.map
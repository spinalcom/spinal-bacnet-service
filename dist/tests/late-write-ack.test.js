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
/*
 * La confirmation d'une écriture ne dit pas quel objet elle concerne : arrivée après son délai, elle ne doit pas
 * valider une écriture plus récente. Le numéro d'une demande expirée n'est donc pas repris tout de suite.
 */
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Bacnet = require("bacstack");
const A = "10.0.0.1";
const B = "10.0.0.2";
const VALUE = [{ type: 4, value: 1 }];
function newClient(options = {}) {
    const client = new Bacnet(Object.assign({ port: 47984, interface: "127.0.0.1", apduTimeout: 60 }, options));
    client._transport.send = (_b, _o, _r, cb) => cb && cb();
    const write = (address, instance) => {
        const before = new Set(Object.keys(client._invokeStore));
        const done = new Promise((resolve) => client.writeProperty(address, null, { type: 4, instance }, 85, VALUE, {}, (e) => resolve(e ? e.message : "ok")));
        const id = Number(Object.keys(client._invokeStore).find((k) => !before.has(k)));
        return { id, done };
    };
    /** confirmation d'écriture (SimpleAck, service 15) */
    const ack = (address, id) => {
        const apdu = Buffer.from([0x20, id, 15]);
        client._handlePdu(address, 0x20, apdu, 0, apdu.length, null, undefined);
    };
    return { client, write, ack };
}
(0, node_test_1.default)("une confirmation en retard ne valide pas une écriture plus récente", () => __awaiter(void 0, void 0, void 0, function* () {
    const { client, write, ack } = newClient();
    try {
        const late = write(A, 1);
        strict_1.default.equal(yield late.done, "ERR_TIMEOUT");
        client._invokeCounter = late.id + 1; // le compteur a fait un tour complet : il propose le même numéro
        const recent = write(A, 2);
        strict_1.default.notEqual(recent.id, late.id);
        ack(A, late.id);
        strict_1.default.equal(yield Promise.race([recent.done, Promise.resolve("en attente")]), "en attente");
        ack(A, recent.id);
        strict_1.default.equal(yield recent.done, "ok");
    }
    finally {
        client.close();
    }
}));
(0, node_test_1.default)("le numéro reste utilisable pour un autre automate, et pour le même après le délai", () => __awaiter(void 0, void 0, void 0, function* () {
    const { client, write } = newClient({ retiredInvokeIdTime: 40 });
    try {
        const late = write(A, 1);
        yield late.done;
        client._invokeCounter = late.id + 1;
        const other = write(B, 1);
        strict_1.default.equal(other.id, late.id);
        yield other.done;
        yield new Promise((r) => setTimeout(r, 60));
        client._invokeCounter = late.id + 1;
        const again = write(A, 1);
        strict_1.default.equal(again.id, late.id);
        yield again.done;
    }
    finally {
        client.close();
    }
}));
(0, node_test_1.default)("même automate, adresse donnée en texte ou en objet : même mise de côté", () => __awaiter(void 0, void 0, void 0, function* () {
    const { client, write } = newClient();
    try {
        const late = write({ address: A, port: 47808 }, 1);
        yield late.done;
        client._invokeCounter = late.id + 1;
        const next = write(A, 1);
        strict_1.default.notEqual(next.id, late.id);
        yield next.done;
    }
    finally {
        client.close();
    }
}));
(0, node_test_1.default)("tous les numéros mis de côté : le plus ancien est repris, l'écriture n'est pas bloquée", () => {
    const { client } = newClient();
    try {
        for (let id = 0; id < 256; id++)
            client._retireInvokeId(id, A);
        client._retiredIds.get(client._receiverKey(A)).set(77, Date.now() + 1000);
        strict_1.default.equal(client._getInvokeId(A), 77);
    }
    finally {
        client.close();
    }
});
//# sourceMappingURL=late-write-ack.test.js.map
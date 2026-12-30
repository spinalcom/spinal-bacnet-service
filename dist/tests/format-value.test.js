"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const BacnetUtilities_1 = __importDefault(require("../utils/BacnetUtilities"));
(0, node_test_1.default)("valeur en erreur : vide pour tous les types, jamais l'état 1 d'un point tout ou rien", () => {
    const utilities = BacnetUtilities_1.default;
    const error = utilities._getObjValue([{ type: 105, value: { errorClass: 2, errorCode: 31 } }]);
    for (const type of [0, 2, 3, 4, 5, 19])
        strict_1.default.equal(utilities._formatCurrentValue(error, type), "");
    strict_1.default.equal(utilities._formatCurrentValue(1, 3), true);
    strict_1.default.equal(utilities._formatCurrentValue(0, 5), false);
    strict_1.default.equal(utilities._formatCurrentValue(null, 0), null);
    strict_1.default.equal(utilities._formatCurrentValue(21.5, 0), 21.5);
});
//# sourceMappingURL=format-value.test.js.map
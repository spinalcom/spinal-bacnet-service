import test from "node:test";
import assert from "node:assert/strict";
import BacnetUtilities from "../utils/BacnetUtilities";

test("valeur en erreur : vide pour tous les types, jamais l'état 1 d'un point tout ou rien", () => {
	const utilities = BacnetUtilities as any;
	const error = utilities._getObjValue([{ type: 105, value: { errorClass: 2, errorCode: 31 } }]);
	for (const type of [0, 2, 3, 4, 5, 19]) assert.equal(utilities._formatCurrentValue(error, type), "");
	assert.equal(utilities._formatCurrentValue(1, 3), true);
	assert.equal(utilities._formatCurrentValue(0, 5), false);
	assert.equal(utilities._formatCurrentValue(null, 0), null);
	assert.equal(utilities._formatCurrentValue(21.5, 0), 21.5);
});

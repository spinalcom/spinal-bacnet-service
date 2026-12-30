export interface IRequestArray {
    objectId: {
        type: string | number;
        instance: string | number;
    };
    /** `index` : élément d'une propriété tableau (absent : la propriété entière) */
    properties: Array<{
        id: number | string;
        index?: number;
    }>;
}
export interface IWriteRequest {
    address: string;
    SADR?: any;
    priority?: number;
    /** true : relâche la priorité (écrit NULL) ; `value` est ignorée. Le graphe ne transporte pas null. */
    release?: boolean;
    deviceId: number | string;
    objectId: {
        type: number | string;
        instance: number | string;
    };
    value: string | number | boolean;
    id: string | number;
}

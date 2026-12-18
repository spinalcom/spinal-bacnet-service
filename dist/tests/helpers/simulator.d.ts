export interface SimObject {
    type: number;
    instance: number;
    name: string;
    description?: string;
    units?: number;
    pv: any;
    priorityArray?: (any | null)[];
    relinquishDefault?: any;
    outOfService?: boolean;
    fault?: boolean;
    overridden?: boolean;
    inAlarm?: boolean;
    min?: number;
    max?: number;
    stateText?: string[];
    generator?: (t: number) => any;
}
export interface SimDeviceConfig {
    deviceId: number;
    name: string;
    port: number;
    address?: string;
    vendorId?: number;
    vendorName?: string;
    modelName?: string;
    supportsRpm?: boolean;
    supportsCov?: boolean;
    answerWhoIs?: boolean;
    segmentation?: number;
    responseDelayMs?: number;
    objects?: SimObject[];
    /**
     * Comportements non conformes observés sur site pour Object_List lu par index :
     *  - noCount     : l'index 0 (longueur) est refusé ;
     *  - repeatLast  : un index hors limites renvoie le dernier élément au lieu d'une erreur ;
     *  - emptyAfterEnd : un index hors limites renvoie une liste vide.
     */
    objectListQuirks?: Array<"noCount" | "repeatLast" | "emptyAfterEnd">;
}
export declare class SimDevice {
    cfg: SimDeviceConfig;
    peerPort: number;
    client: any;
    objects: Map<string, SimObject>;
    subs: {
        address: string;
        port: number;
        processId: number;
        objectKey: string;
        expires: number;
    }[];
    private timer?;
    writes: any[];
    constructor(cfg: SimDeviceConfig, peerPort?: number);
    private bitstring;
    private servicesBits;
    private effectivePv;
    /** Renvoie la liste de valeurs applicatives d'une propriété, ou null si inconnue */
    prop(objType: number, instance: number, pid: number, index?: number): any[] | null;
    private allProps;
    start(): Promise<void>;
    private sendIAm;
    /** Envoie une notification COV non confirmée à chaque abonné de l'objet */
    notify(o: SimObject, force?: boolean): void;
    stop(): void;
}
export declare function defaultObjects(): SimObject[];

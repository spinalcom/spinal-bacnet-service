/** État réel d'un objet BACnet (voir BacnetUtilities.getPointStatus) ; une propriété non lue est absente. */
export interface IPointStatus {
    type: number;
    instance: number;
    /** Status_Flags */
    flags?: {
        inAlarm: boolean;
        fault: boolean;
        overridden: boolean;
        outOfService: boolean;
    };
    /** Present_Value, lue sur demande */
    value?: boolean | string | number;
    /** Reliability (0 = aucun défaut détecté) */
    reliability?: number;
    /** libellés des états d'un multi-états : l'état 1 est stateText[0] */
    stateText?: string[];
    activeText?: string;
    inactiveText?: string;
    error?: string;
}

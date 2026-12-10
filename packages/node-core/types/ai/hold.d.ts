/** Money reserved in the budget for one paid call ({ai_holds} row); settled after the call. */
export class Hold {
    /**
     * @param {number} id positive {ai_holds}.id
     * @param {string} month YYYY-MM
     * @param {number} micros >= 0
     * @param {string} slot
     */
    constructor(id: number, month: string, micros: number, slot: string);
    /** @readonly */ readonly id: number;
    /** @readonly */ readonly month: string;
    /** @readonly */ readonly micros: number;
    /** @readonly */ readonly slot: string;
}

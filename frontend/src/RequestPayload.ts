interface RequestPayload {
    jobs: Job[];
    misc: Misc;
}

export default RequestPayload

export interface Job {
    name: string;
    startDate: string;
    // empty means still employed there
    endDate: string;
    pay: Pay[];
    bonus: Bonus;
    signingBonus: SigningBonus;
    stocks: Stock[];
}

export interface Pay {
    startDate: string;
    amount: number;
}

export interface Bonus {
    // percent of base pay used to predict bonuses that haven't happened yet
    default: number;
    past: PastBonus[];
}

export interface PastBonus {
    endDate: string;
    amount: number;
}

export interface SigningBonus {
    amount: number;
    duration: {
        years: number;
        months: number;
    };
}

export interface Stock {
    name: string;
    ticker: string;
    shares: number;
    startDate: string;
    endDate: string;
}

export interface Misc {
    startDate: string;
    endDate: string;
    predictedInflation: number;
}

export const defaultRequestPayload: RequestPayload = {
    "jobs": [
        {
            "name": "My Job",
            "startDate": "2022-01-10",
            "endDate": "",
            "pay": [
                {
                    "startDate": "2022-01-10",
                    "amount": 100000
                }
            ],
            "bonus": {
                "default": 0.10,
                "past": []
            },
            "signingBonus": {
                "amount": 10000,
                "duration": {
                    "years": 1,
                    "months": 0
                }
            },
            "stocks": [
                {
                    "name": "On Hire Stock Award",
                    "ticker": "MSFT",
                    "shares": 100,
                    "startDate": "2022-01-10",
                    "endDate": "2025-08-15"
                }
            ]
        }
    ],
    "misc": {
        "startDate": "2022-01-10",
        "endDate": "2026-01-10",
        "predictedInflation": 1.03
    }
}

import RequestPayload, { Job, Misc, Pay, PastBonus, Stock, parseRequestPayload } from "./RequestPayload";
import React, { useState } from "react";
import FileSaver from 'file-saver';

interface State
{
    "payload": RequestPayload
}

interface Props
{
    initialState: RequestPayload;
    submitCallback: (payload: RequestPayload) => Promise<void>;
}

const Form: React.FC<Props> = ({ initialState, submitCallback }) =>
{
    // Create a state to store the input fields
    const [state, setState] = useState<State>({ "payload": initialState });
    const [importError, setImportError] = useState<string | null>(null);

    // every job edit goes through here so the rest of the payload is left untouched
    const updateJob = (index: number, update: (job: Job) => Job) =>
    {
        setState(prevState => ({
            payload: {
                ...prevState.payload,
                jobs: prevState.payload.jobs.map((job, i) => i === index ? update(job) : job)
            }
        }));
    };

    const roundTo = (value: number, digits: number): number =>
    {
        const factor = Math.pow(10, digits);
        return Math.round(value * factor) / factor;
    }

    // mirrors the backend rule: the most recent pay entry that started before the given date
    const getBasePayAt = (job: Job, date: string): number =>
    {
        const sorted = [...job.pay].sort((a, b) => a.startDate < b.startDate ? 1 : -1);

        for (const pay of sorted)
        {
            if (date > pay.startDate)
            {
                return pay.amount;
            }
        }

        return 0;
    }

    //#region miscellaneous

    const handleMiscellaneous = (event: React.ChangeEvent<HTMLInputElement>) =>
    {
        setState(prevState =>
        {
            const misc: Misc = {
                ...prevState.payload.misc,
            }

            switch (event.target.name)
            {
                case "predictedInflation":
                    misc.predictedInflation = +event.target.value;
                    break;

                case "startDate":
                    misc.startDate = event.target.value;
                    break;

                case "endDate":
                    misc.endDate = event.target.value;
                    break;

                default:
                    break;
            }

            return ({
                payload: {
                    ...prevState.payload,
                    misc: misc
                }
            })
        });
    };

    const miscellaneous = (
        <div>
            <h3>Miscellaneous</h3>
            <label>
                <span>Start Date </span>
                <input
                    type="date"
                    name="startDate"
                    value={state.payload.misc.startDate}
                    onChange={(event) => handleMiscellaneous(event)}
                />
            </label>
            <br />
            <label>
                <span>End Date </span>
                <input
                    type="date"
                    name="endDate"
                    value={state.payload.misc.endDate}
                    onChange={(event) => handleMiscellaneous(event)}
                />
            </label>
            <br />
            <label>
                <span>Predicted future inflation (for stock price prediction and more) </span>
                <input
                    type="number"
                    name="predictedInflation"
                    value={Number(state.payload.misc.predictedInflation).toString()}
                    onChange={(event) => handleMiscellaneous(event)}
                    min={1}
                    max={1.3}
                    step={0.01}
                />
            </label>
            <hr />
        </div>
    )

    //#endregion

    //#region basePay

    const addPay = (jobIndex: number) =>
    {
        const job = state.payload.jobs[jobIndex];

        const newPay: Pay =
        {
            startDate: job.startDate,
            amount: 0,
        };

        updateJob(jobIndex, job => ({ ...job, pay: [...job.pay, newPay] }));
    };

    const removePay = (jobIndex: number, index: number) =>
    {
        updateJob(jobIndex, job => ({ ...job, pay: job.pay.filter((_, i) => i !== index) }));
    };

    const handlePayChange = (jobIndex: number, index: number, event: React.ChangeEvent<HTMLInputElement>) =>
    {
        const name = event.target.name;
        const value = event.target.value;

        updateJob(jobIndex, job => ({
            ...job,
            pay: job.pay.map((pay, i) =>
            {
                if (i !== index)
                {
                    return pay;
                }

                const updated: Pay = { ...pay };

                switch (name)
                {
                    case "amount":
                        updated.amount = +value;
                        break;

                    case "startDate":
                        updated.startDate = value;
                        break;

                    default:
                        break;
                }

                return updated;
            })
        }));
    };

    const createPay = (jobIndex: number, pay: Pay, index: number) =>
    {
        return (
            <div key={index}>
                <label>
                    <span>Start Date </span>
                    <input
                        type="date"
                        name="startDate"
                        value={pay.startDate}
                        onChange={(event) => handlePayChange(jobIndex, index, event)}
                    />
                </label>
                <br />
                <label>
                    <span>Annual base pay (USD) </span>
                    <input
                        type="number"
                        name="amount"
                        value={Number(pay.amount).toString()}
                        onChange={(event) => handlePayChange(jobIndex, index, event)}
                        min={0}
                        step={0.01}
                    />
                </label>
                <br />
                <button type="button" onClick={() => removePay(jobIndex, index)}>
                    Remove
                </button>
                <hr />
            </div>
        )
    }

    const createBase = (job: Job, jobIndex: number) => (
        <div>
            <h4>Base Pay</h4>
            {job.pay.map((pay, index) => createPay(jobIndex, pay, index))}
            <button type="button" onClick={() => addPay(jobIndex)}>
                Add
            </button>
            <hr />
        </div>
    )

    //#endregion

    //#region signingBonus

    const handleSigningBonusChange = (jobIndex: number, event: React.ChangeEvent<HTMLInputElement>) =>
    {
        const name = event.target.name;
        const value = event.target.value;

        updateJob(jobIndex, job =>
        {
            const signingBonus = {
                ...job.signingBonus,
                duration: { ...job.signingBonus.duration }
            };

            switch (name)
            {
                case "amount":
                    signingBonus.amount = +value;
                    break;

                case "years":
                    signingBonus.duration.years = +value;
                    break;

                case "months":
                    signingBonus.duration.months = +value;
                    break;

                default:
                    break;
            }

            return { ...job, signingBonus: signingBonus };
        });
    };

    const createSigningBonus = (job: Job, jobIndex: number) => (
        <div>
            <h4>Signing Bonus</h4>
            <label>
                <span>Total amount of the Signing Bonus (USD) </span>
                <input
                    type="number"
                    name="amount"
                    value={Number(job.signingBonus.amount).toString()}
                    onChange={(event) => handleSigningBonusChange(jobIndex, event)}
                    min={0}
                    step={0.01}
                />
            </label>
            <br />
            <span>Total duration until signing bonus fully vests: </span>
            <label>
                <span>Years </span>
                <input
                    type="number"
                    name="years"
                    value={Number(job.signingBonus.duration.years).toString()}
                    onChange={(event) => handleSigningBonusChange(jobIndex, event)}
                    min={0}
                    step={1}
                />
            </label>
            <label>
                <span> Months </span>
                <input
                    type="number"
                    name="months"
                    value={Number(job.signingBonus.duration.months).toString()}
                    onChange={(event) => handleSigningBonusChange(jobIndex, event)}
                    min={0}
                    max={11}
                    step={1}
                />
            </label>
            <hr />
        </div>
    )

    //#endregion

    //#region annualBonus

    const addPastBonus = (jobIndex: number) =>
    {
        const newBonus: PastBonus =
        {
            endDate: state.payload.jobs[jobIndex].startDate,
            amount: 0,
        };

        updateJob(jobIndex, job => ({
            ...job,
            bonus: { ...job.bonus, past: [...job.bonus.past, newBonus] }
        }));
    };

    const removePastBonus = (jobIndex: number, index: number) =>
    {
        updateJob(jobIndex, job => ({
            ...job,
            bonus: { ...job.bonus, past: job.bonus.past.filter((_, i) => i !== index) }
        }));
    };

    const handlePastBonusChange = (jobIndex: number, index: number, event: React.ChangeEvent<HTMLInputElement>) =>
    {
        const name = event.target.name;
        const value = event.target.value;

        updateJob(jobIndex, job => ({
            ...job,
            bonus: {
                ...job.bonus,
                past: job.bonus.past.map((bonus, i) =>
                {
                    if (i !== index)
                    {
                        return bonus;
                    }

                    const updated: PastBonus = { ...bonus };

                    switch (name)
                    {
                        case "amount":
                            updated.amount = +value;
                            break;

                        case "endDate":
                            updated.endDate = value;
                            break;

                        default:
                            break;
                    }

                    return updated;
                })
            }
        }));
    };

    const handleBonusDefaultChange = (jobIndex: number, event: React.ChangeEvent<HTMLInputElement>) =>
    {
        const value = +event.target.value;

        updateJob(jobIndex, job => ({ ...job, bonus: { ...job.bonus, default: value } }));
    };

    const createPastBonus = (jobIndex: number, bonus: PastBonus, index: number) =>
    {
        return (
            <div key={index}>
                <label>
                    <span>End Date </span>
                    <input
                        type="date"
                        name="endDate"
                        value={bonus.endDate}
                        onChange={(event) => handlePastBonusChange(jobIndex, index, event)}
                    />
                </label>
                <br />
                <label>
                    <span>Bonus amount (USD) </span>
                    <input
                        type="number"
                        name="amount"
                        value={Number(bonus.amount).toString()}
                        onChange={(event) => handlePastBonusChange(jobIndex, index, event)}
                        min={0}
                        step={0.01}
                    />
                </label>
                <br />
                <button type="button" onClick={() => removePastBonus(jobIndex, index)}>
                    Remove
                </button>
                <hr />
            </div>
        )
    }

    const createAnnualBonus = (job: Job, jobIndex: number) =>
    {
        // the percent default is forward looking: applied against the latest base pay
        const forwardBasePay = getBasePayAt(job, job.endDate || state.payload.misc.endDate);
        const forwardBonusAmount = roundTo(forwardBasePay * job.bonus.default, 2);

        return (
            <div>
                <h4>Annual Bonus</h4>
                <label>
                    <span>Default percent multiplier of base pay (used as a prediction for future years) </span>
                    <input
                        type="number"
                        name="default"
                        value={Number(job.bonus.default).toString()}
                        onChange={(event) => handleBonusDefaultChange(jobIndex, event)}
                        min={0}
                        max={1}
                        step={0.01}
                    />
                </label>
                <label>
                    <span> = </span>
                    <input
                        type="text"
                        value={`$${forwardBonusAmount}`}
                        readOnly
                        title="Predicted bonus amount based on the latest base pay"
                    />
                </label>
                <hr />
                {job.bonus.past.map((bonus, index) => createPastBonus(jobIndex, bonus, index))}
                <button type="button" onClick={() => addPastBonus(jobIndex)}>
                    Add
                </button>
                <hr />
            </div>
        )
    }

    //#endregion

    //#region stocks

    const addStock = (jobIndex: number) =>
    {
        const job = state.payload.jobs[jobIndex];

        const newStock: Stock =
        {
            name: "",
            ticker: job.stocks.at(-1)?.ticker ?? "MSFT",
            shares: 0,
            startDate: job.startDate,
            endDate: job.startDate,
        };

        updateJob(jobIndex, job => ({ ...job, stocks: [...job.stocks, newStock] }));
    };

    const removeStock = (jobIndex: number, index: number) =>
    {
        updateJob(jobIndex, job => ({ ...job, stocks: job.stocks.filter((_, i) => i !== index) }));
    };

    const handleStockChange = (jobIndex: number, index: number, event: React.ChangeEvent<HTMLInputElement>) =>
    {
        const name = event.target.name;
        const value = event.target.value;

        updateJob(jobIndex, job => ({
            ...job,
            stocks: job.stocks.map((stock, i) =>
            {
                if (i !== index)
                {
                    return stock;
                }

                const updated: Stock = { ...stock };

                switch (name)
                {
                    case "name":
                        updated.name = value;
                        break;

                    case "ticker":
                        updated.ticker = value;
                        break;

                    case "shares":
                        updated.shares = +value;
                        break;

                    case "startDate":
                        updated.startDate = value;
                        break;

                    case "endDate":
                        updated.endDate = value;
                        break;

                    default:
                        console.error("Unknown target " + name)
                        break;
                }

                return updated;
            })
        }));
    };

    const createStock = (jobIndex: number, stock: Stock, index: number) =>
    {
        return (
            <div key={index}>
                <label>
                    <span>Name </span>
                    <input
                        type="text"
                        name="name"
                        value={stock.name}
                        onChange={(event) => handleStockChange(jobIndex, index, event)}
                    />
                </label>
                <br />
                <label>
                    <span>Ticker </span>
                    <input
                        type="text"
                        name="ticker"
                        value={stock.ticker}
                        onChange={(event) => handleStockChange(jobIndex, index, event)}
                    />
                </label>
                <br />
                <label>
                    <span>Number of shares </span>
                    <input
                        type="number"
                        name="shares"
                        value={Number(stock.shares).toString()}
                        onChange={(event) => handleStockChange(jobIndex, index, event)}
                        min={0}
                        step={1}
                    />
                </label>
                <br />
                <label>
                    <span>Start Date </span>
                    <input
                        type="date"
                        name="startDate"
                        value={stock.startDate}
                        onChange={(event) => handleStockChange(jobIndex, index, event)}
                    />
                </label>
                <br />
                <label>
                    <span>End Date </span>
                    <input
                        type="date"
                        name="endDate"
                        value={stock.endDate}
                        onChange={(event) => handleStockChange(jobIndex, index, event)}
                    />
                </label>
                <br />
                <button type="button" onClick={() => removeStock(jobIndex, index)}>
                    Remove
                </button>
                <hr />
            </div>
        )
    }

    const createStocks = (job: Job, jobIndex: number) => (
        <div>
            <h4>Stocks</h4>
            {job.stocks.map((stock, index) => createStock(jobIndex, stock, index))}
            <button type="button" onClick={() => addStock(jobIndex)}>
                Add
            </button>
            <hr />
        </div>
    )

    //#endregion

    //#region jobs

    const addJob = () =>
    {
        const newJob: Job =
        {
            name: "New Job",
            startDate: state.payload.misc.startDate,
            endDate: "",
            pay: [],
            bonus: { default: 0.1, past: [] },
            signingBonus: { amount: 0, duration: { years: 0, months: 0 } },
            stocks: [],
        };

        setState(prevState => ({
            payload: {
                ...prevState.payload,
                jobs: [...prevState.payload.jobs, newJob]
            }
        }));
    };

    const removeJob = (index: number) =>
    {
        setState(prevState => ({
            payload: {
                ...prevState.payload,
                jobs: prevState.payload.jobs.filter((_, i) => i !== index)
            }
        }));
    };

    const handleJobChange = (jobIndex: number, event: React.ChangeEvent<HTMLInputElement>) =>
    {
        const name = event.target.name;
        const value = event.target.value;

        updateJob(jobIndex, job =>
        {
            const updated: Job = { ...job };

            switch (name)
            {
                case "name":
                    updated.name = value;
                    break;

                case "startDate":
                    updated.startDate = value;
                    break;

                case "endDate":
                    updated.endDate = value;
                    break;

                default:
                    break;
            }

            return updated;
        });
    };

    const createJob = (job: Job, index: number) => (
        <div key={index}>
            <h2>{job.name}</h2>
            <label>
                <span>Company </span>
                <input
                    type="text"
                    name="name"
                    value={job.name}
                    onChange={(event) => handleJobChange(index, event)}
                />
            </label>
            <br />
            <label>
                <span>Start at company </span>
                <input
                    type="date"
                    name="startDate"
                    value={job.startDate}
                    onChange={(event) => handleJobChange(index, event)}
                />
            </label>
            <br />
            <label>
                <span>End at company (leave empty if still there) </span>
                <input
                    type="date"
                    name="endDate"
                    value={job.endDate}
                    onChange={(event) => handleJobChange(index, event)}
                />
            </label>
            <hr />
            {createBase(job, index)}
            {createSigningBonus(job, index)}
            {createAnnualBonus(job, index)}
            {createStocks(job, index)}
            <button type="button" onClick={() => removeJob(index)}>
                Remove {job.name}
            </button>
            <hr />
        </div>
    )

    //#endregion

    const downloadPayload = (payload: RequestPayload) =>
    {
        const pretty = JSON.stringify(payload, null, 4);

        const blob = new Blob([pretty], { type: "application/json" })

        FileSaver.saveAs(blob, "total-compensation.json")
    }

    const importPayload: React.ChangeEventHandler<HTMLInputElement> = (e: React.ChangeEvent<HTMLInputElement>) =>
    {
        const files = e.target.files;

        if (!files || files.length === 0)
        {
            return;
        }

        const file = files[0];
        // Allow re-selecting the same file later
        e.target.value = "";

        const isJsonFile = file.type === "application/json" || file.name.toLowerCase().endsWith(".json");
        if (!isJsonFile)
        {
            setImportError("Uploaded file is not a JSON file.");
            return;
        }

        const reader = new FileReader();
        reader.onload = () =>
        {
            try
            {
                const result = parseRequestPayload(typeof reader.result === "string" ? reader.result : "");

                setState(prevState => ({
                    ...prevState,
                    payload: result
                }));
                setImportError(null);
            }
            catch (err)
            {
                const message = err instanceof Error ? err.message : "Failed to import JSON file.";
                console.error("Failed to import JSON file:", err);
                setImportError(message);
            }
        };

        reader.onerror = () =>
        {
            setImportError("Failed to read uploaded file.");
        };

        reader.readAsText(file);
    }

    // Use the map function to render the input fields from the state
    return (
        <form>
            {state.payload.jobs.map((job, index) => createJob(job, index))}
            <button type="button" onClick={addJob}>
                Add Job
            </button>
            <hr />
            {miscellaneous}
            {importError && <p role="alert" style={{ color: "red" }}>{importError}</p>}
            <button type="button" onClick={async () => await submitCallback(state.payload)}>
                Submit
            </button>
            <span> </span>
            <button type="button" onClick={async () => await downloadPayload(state.payload)}>
                Export
            </button>
            <button type="button" onClick={() => document.getElementById('import-button-hidden')!.click()}>
                Import
            </button>
            <input
                id="import-button-hidden"
                type="file"
                accept=".json,application/json"
                onChange={importPayload}
                style={{ display: "none" }}
            />
        </form>
    );
};

export default Form;

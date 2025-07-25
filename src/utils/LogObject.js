import { v4 as uuidv4 } from 'uuid';

class LogObject {
    constructor(requestId, url) {
        this.requestId = requestId;
        this.url = url;
        this.startTime = new Date();
        this.steps = [];
        this.metadata = {};
    }

    /**
     * Add a step to the log
     * @param {string} action - Action name
     * @param {Object} data - Additional data for the step
     */
    addStep(action, data = {}) {
        const step = {
            id: uuidv4(),
            action,
            timestamp: new Date(),
            data,
            duration: null
        };

        // Calculate duration from previous step
        if (this.steps.length > 0) {
            const prevStep = this.steps[this.steps.length - 1];
            step.duration = step.timestamp - prevStep.timestamp;
        } else {
            step.duration = step.timestamp - this.startTime;
        }

        this.steps.push(step);
    }

    /**
     * Add metadata to the log
     * @param {string} key - Metadata key
     * @param {any} value - Metadata value
     */
    addMetadata(key, value) {
        this.metadata[key] = value;
    }

    /**
     * Mark the log as completed
     * @param {string} status - Final status (success, error, queued)
     * @param {Object} result - Final result data
     */
    complete(status, result = {}) {
        this.endTime = new Date();
        this.totalDuration = this.endTime - this.startTime;
        this.status = status;
        this.result = result;

        this.addStep('log_complete', {
            status,
            totalDuration: this.totalDuration,
            totalSteps: this.steps.length
        });
    }

    error(error) {
        this.endTime = new Date();
        this.totalDuration = this.endTime - this.startTime;
        this.status = 'failed';
        this.result = error;

        this.addStep('log_complete', {
            status: this.status,
            totalDuration: this.totalDuration,
            totalSteps: this.steps.length,
        });
    }

    /**
     * Get a summary of the log
     * @returns {Object} Log summary
     */
    getSummary() {
        return {
            requestId: this.requestId,
            url: this.url,
            status: this.status,
            startTime: this.startTime,
            endTime: this.endTime,
            totalDuration: this.totalDuration,
            totalSteps: this.steps.length,
            metadata: this.metadata
        };
    }

    /**
     * Get the full log object
     * @returns {Object} Complete log object
     */
    getFullLog() {
        return {
            requestId: this.requestId,
            url: this.url,
            status: this.status,
            startTime: this.startTime,
            endTime: this.endTime,
            totalDuration: this.totalDuration,
            steps: this.steps,
            metadata: this.metadata,
            result: this.result
        };
    }

    /**
     * Get steps by action type
     * @param {string} action - Action name to filter by
     * @returns {Array} Array of matching steps
     */
    getStepsByAction(action) {
        return this.steps.filter(step => step.action === action);
    }

    /**
     * Get the last step
     * @returns {Object|null} Last step or null if no steps
     */
    getLastStep() {
        return this.steps.length > 0 ? this.steps[this.steps.length - 1] : null;
    }

    /**
     * Check if log contains errors
     * @returns {boolean} True if log contains error steps
     */
    hasErrors() {
        return this.steps.some(step => step.action.includes('error'));
    }

    /**
     * Get all error steps
     * @returns {Array} Array of error steps
     */
    getErrorSteps() {
        return this.steps.filter(step => step.action.includes('error'));
    }

    /**
     * Export log as JSON string
     * @returns {string} JSON string representation
     */
    toJSON() {
        return JSON.stringify(this.getFullLog(), null, 2);
    }

    /**
     * Create log from JSON string
     * @param {string} jsonString - JSON string representation
     * @returns {LogObject} New LogObject instance
     */
    static fromJSON(jsonString) {
        const data = JSON.parse(jsonString);
        const logObject = new LogObject(data.requestId, data.url);

        logObject.status = data.status;
        logObject.startTime = new Date(data.startTime);
        logObject.endTime = data.endTime ? new Date(data.endTime) : null;
        logObject.totalDuration = data.totalDuration;
        logObject.steps = data.steps.map(step => ({
            ...step,
            timestamp: new Date(step.timestamp)
        }));
        logObject.metadata = data.metadata;
        logObject.result = data.result;

        return logObject;
    }
}

export default LogObject; 
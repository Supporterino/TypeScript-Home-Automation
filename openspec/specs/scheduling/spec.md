# Scheduling

## Purpose

Cron-based job scheduling using the `cron` npm package. Automations register cron triggers that fire on a schedule, enabling time-based automation logic (e.g. "turn lights on at sunset", "send a daily report").

## Requirements

### Requirement: Job Scheduling

`schedule(id, expression, callback)` MUST:
- Create a `CronJob` from the cron expression
- If a job is already registered under the same `id`, stop the existing `CronJob` before replacing it, so the previous job's timer is not leaked
- Start the job immediately (`start: true`)
- Use the configured timezone (from `TZ` environment variable, or system default)
- Call the callback when the expression matches
- Log each trigger with `{ id, expression }`
- `await` the callback result and catch both synchronous throws and asynchronous rejections, logging them with the job `id` (do not crash the scheduler, do not surface an unhandled rejection)

The `id` parameter MUST be unique and is typically formatted as `"<automationName>:cron:<triggerIndex>"`.

#### Scenario: Re-scheduling an existing id stops the old job

- **WHEN** `schedule()` is called with an `id` that already has a running job
- **THEN** the previously scheduled `CronJob` is stopped before the new one replaces it, and no orphaned timer continues to fire

### Requirement: Job Removal

`remove(id)` MUST:
- Stop the cron job
- Remove it from the internal map

`removeByPrefix(prefix)` MUST:
- Stop all jobs whose IDs start with the given prefix
- Remove them from the internal map
- Log the count of removed jobs

This is used during automation shutdown (`stopAll()` passes `"<automationName>:"`).

#### Scenario: A single job is removed

- **WHEN** `remove(id)` is called
- **THEN** the job is stopped and removed from the internal map

#### Scenario: A prefix removes a group of jobs

- **WHEN** `removeByPrefix(prefix)` is called
- **THEN** every matching job is stopped and removed, and the count is logged

### Requirement: Bulk Stop

`stopAll()` MUST:
- Stop all scheduled jobs
- Clear the internal map
- Log the total count of stopped jobs

#### Scenario: All jobs are stopped

- **WHEN** `stopAll()` is called
- **THEN** every job is stopped, the map is cleared, and the total count is
  logged

### Requirement: Timezone

The system MUST read the `TZ` environment variable at construction time. If unset, jobs use the system's default timezone.

The system MUST log the effective timezone on initialization with current system time and local hour for debugging.

#### Scenario: The effective timezone is resolved and logged

- **WHEN** the scheduler is constructed
- **THEN** it reads `TZ` and falls back to the system default, logging the
  effective timezone with the current system time and local hour

### Requirement: Error Handling

The system MUST catch errors thrown by job callbacks and log them with the job `id`. This MUST include asynchronous rejections from callbacks that return a promise — the scheduler MUST `await` the callback so a rejected promise is captured and logged rather than becoming an unhandled rejection. A failing callback MUST NOT affect other scheduled jobs or prevent future executions of the same job.

#### Scenario: Async rejection in a callback is caught

- **WHEN** a scheduled callback returns a promise that rejects
- **THEN** the rejection is caught and logged with the job `id`, and does not become an unhandled promise rejection

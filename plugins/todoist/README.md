# Todoist

Create a connection with a personal API token and the ID of an existing Todoist project. Copy the project ID from its URL. Create another connection for a different project.

Use Todoist tools to list and read active tasks, create tasks, set due dates and priorities, complete tasks, and post comments. Completing a recurring task advances its recurrence in Todoist. In Bot → Schedules & Watches, **Todoist task changes** follows changes in this project using Todoist’s sync token. The first watch starts with new changes and resumes from the saved token after a restart. If Todoist sends a full replacement snapshot, Varin records the new coverage boundary.

Use todoist_deliver to post a successful run’s final answer to the original task. Writes send the original Varin operation as a stable Todoist Sync command UUID. If a write has no receipt, check the task or project before repeating it. [Todoist API](https://developer.todoist.com/api/v1/)

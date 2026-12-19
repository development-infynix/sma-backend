# Contests (2026-12-19)

A contest is a list of tasks: products or services to sell, each with a count. Each person completes them on their
own, with proof that is checked, and earns points for completing all of them. It never pays money, and it does not count in Incentives.

## Who does what

| Who | What |
| --- | --- |
| Admin | Hosts: creates for every salon or some; edits, ends and deletes any, and removes participants; checks any work; the settings |
| Cluster manager with the Contests menu | Checks work from their salons. Hosts for their own salons once admin allows it |
| Salon manager with the menu | Takes part in product contests only. Hosts for their own salon once admin allows it, without checking the work |
| Staff with the menu | Take part in product and service contests |

Cluster and salon managers edit, end and delete, and remove participants from, only what they created, also after hosting is switched off for them. A
salon manager sees everyone's progress and work in a contest they host.

Who may join follows the settings, and the contest's `kind` and salons: the active staff, and for a product contest the salon's manager too. `contest_salons` with no rows means every salon, ones added later too.

## Participating

- People join themselves (`contest_participants`), from when the contest is created until participation
  closes (`join_by` and `join_time`, set by the host, no later than the end).
- Everyone who can open the contest sees who joined and their progress. Proof and notes stay with the person,
  the host and whoever checks the work.
- They can leave until they submit work. After that only the host can remove them.
- Someone the host removed cannot join again; the host can add them back, also after it closed. Meanwhile their work is
  kept, but is not shown, checked or counted. Points already given stay.

## Tasks

- 1 to 20 (`contest_tasks`), all products or all services, as the contest's `kind`: a title and a count for each person.
- Each product may have an image (JPEG, PNG or WebP, 10 MB). Changing the contest to services removes them.
- A contest has a start and an end, each a date and a time (India time), and the tasks can be completed while it is live:
  through the end minute, so 23:59 is the whole last day.
- Progress is how many of the tasks a person has completed (`src/contests/progress.ts`), worked out on read: waiting and
  verified ones together show it, and only verified ones count for points. The count itself (say 70) is not added up
  bit by bit: a person submits a task when it is done.

## Submitting a task

- Up to 3 files as proof (image, PDF, Excel, CSV or Word, 10 MB each) and an optional note.
- Once for each task; after a rejection it can be submitted again.
- Everyone submits their own work only; nobody can submit for someone else.
- It can be removed while it waits: by whoever sent it in, or admin. Admin can also remove a rejected one. A
  verified one stays.

## Checking

Once, by the salon's cluster manager or admin: verified or rejected, for good. "Verify all" takes every one waiting at
the caller's salons. Work from an ended or finished contest can still be checked.

## Points

Given when all the tasks are completed and verified, once (`source` `contest`, `source_id` the contest,
`source_key` `all`, `earned_on` the last day one was submitted). The contest's own points (0: none), or the
default in Rewards, Applications (`settings` `points_contests`), which gives nothing while off nor for months before it
was switched on. Points stay when the contest is changed or deleted.

They are offered after each check and after an edit, as someone may have completed the tasks that are left. A contest that is
given points later pays those who had already reached it at the next of these.

## Settings (admin, the gear)

| Setting | `settings` key | Until saved |
| --- | --- | --- |
| Cluster managers can host | `contests_cluster_host` | off |
| Salon managers can host | `contests_managers_host` | off |
| Staff can participate | `contests_staff_join` | on |
| Salon managers can participate, in product contests only | `contests_managers_join` | on |
| Proof required | `contests_photo_required` | on |

Cluster managers never participate; the drawer shows them switched off. Switching staff or salon managers off stops new
people joining: those already in a contest go on.

A change is in the activity log. Work already submitted stays as it is.

## Editing

Once someone joined: product or service stays, and so does their salon. Once work is in, the dates must include it, and
the tasks it is for stay. Other tasks can be changed, added and taken out.
An ended contest cannot be edited.

The edit form does not show the start, end and participation fields. The host chooses what to do with the contest instead:

| Choice | What it does |
| --- | --- |
| As it is | Nothing; a contest on hold resumes |
| Extend | A later end. One that had finished is live again |
| Open participation | A new time for participation to close, no later than the end |
| On hold (`on_hold`) | Participants cannot join, leave, submit or take back work. The work already in is still checked, and the end does not move |

Extending or opening participation also resumes a contest on hold. The start cannot be changed in the form.

## Endpoints (`/contests`)

`GET /` (`view` `live`, `all` or `ended`), `GET /mine`, `GET|PUT /settings`, `GET /:id`, `POST /`, `PATCH /:id` (the whole
contest), `POST|DELETE /:id/tasks/:taskId/image`
(multipart `file`), `POST /:id/end`, `DELETE /:id`, `POST|DELETE /:id/join`, `POST|DELETE /:id/participants/:userId` (add back, remove), `POST /:id/tasks/:taskId/entries` (multipart: `note`, `file`),
`POST /:id/verify-all`, `PATCH /entries/:id/verify`, `DELETE /entries/:id`.

/** Work only on the displayed revision of each failed task. The server
 * still checks the release, owner, source, timestamp and state on each POST.
 * A new render replaces the plan. A second invocation cannot replay it.
 */
export function retryPlan(release, jobs, post) {
  const tasks = jobs.filter(job =>
    job.canRetry && job.recovery === "manual" && ["failed", "timed_out"].includes(job.state)
  ).map(({id, updatedAt}) => ({id, updatedAt}));
  let pending;
  async function submit(progress) {
    let accepted = 0, skipped = 0;
    for (const {id, updatedAt} of tasks) {
      progress(accepted + skipped + 1, tasks.length);
      try {
        await post(release + "/media-jobs/" + id, {action:"retry", updatedAt});
        accepted++;
      } catch (error) {
        // Stale or no longer available. Do not silently retry with a new timestamp.
        if (error.status === 404 || error.status === 409) {
          skipped++;
          continue;
        }
        if (error.status === 401 || error.status === 403) throw error;
        return {accepted, skipped, unknown:tasks.length - accepted - skipped};
      }
    }
    return {accepted, skipped, unknown:0};
  }
  return {count:tasks.length, run:progress => pending ??= submit(progress)};
}

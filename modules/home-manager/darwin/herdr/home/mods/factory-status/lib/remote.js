// Where a branch's pull request lives, from the repository's remote and what `gh pr view` said.

/** A git remote's { site, slug } on GitHub or Bitbucket Cloud, else null. */
export function parseRemote(url) {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([\w.-]+)(?::\d+(?=\/))?[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/*$/i.exec((url ?? '').trim())
  if (!m) return null
  // An ssh alias such as github.com-work still means github.com.
  const site = /^(?:ssh\.)?github\.com(?:-|$)/i.test(m[1]) ? 'github.com' : /^(?:altssh\.)?bitbucket\.org(?:-|$)/i.test(m[1]) ? 'bitbucket.org' : null
  return site && { site, slug: `${m[2]}/${m[3]}` }
}

const path = (branch) => branch.split('/').map(encodeURIComponent).join('/')

/** The PR button: { label, tip, url } or, when there is nothing to open, { label, tip }.
 *  `gh`: { code, stdout, stderr } of `gh pr view --json number,state,url`, or null when not asked. */
export function prButton({ branch, base, remote, pushed, gh }) {
  const at = parseRemote(remote)
  if (!remote) return { label: 'PR', tip: 'This repository has no remote, so it has no pull requests' }
  if (!at) return { label: 'PR', tip: 'Pull requests open for GitHub and Bitbucket remotes only' }
  if (!branch) return { label: 'PR', tip: 'No branch is checked out here' }
  if (base ? branch === base : ['main', 'master'].includes(branch)) return { label: 'PR', tip: `${branch} is the base branch; a pull request needs another one` }
  if (at.site === 'github.com') {
    let pr = null
    try { if (gh?.code === 0) pr = JSON.parse(gh.stdout) } catch {}
    if (pr?.state === 'OPEN' && /^https:\/\//.test(pr.url)) return { label: `PR #${pr.number}`, tip: `Open pull request #${pr.number}`, url: pr.url }
    if (!pushed) return { label: 'Create PR', tip: `Push ${branch} first, then create its pull request` }
    // Unknown (gh signed out, offline): the list shows the branch's PR if there is one.
    if (!pr && !/no (?:open )?pull requests? found/i.test(gh?.stderr ?? '')) return { label: 'PR', tip: `Find ${branch}'s pull request on GitHub`, url: `https://github.com/${at.slug}/pulls?q=${encodeURIComponent(`is:pr head:${branch}`)}` }
    return { label: 'Create PR', tip: `Create a pull request for ${branch}`, url: `https://github.com/${at.slug}/compare/${path(branch)}?expand=1` }
  }
  if (!pushed) return { label: 'Create PR', tip: `Push ${branch} first, then create its pull request` }
  // Bitbucket needs a sign-in to look a PR up. The branch's page shows its PR, or the button to create one.
  return { label: 'PR', tip: `Open ${branch} on Bitbucket: its pull request, or the button to create one`, url: `https://bitbucket.org/${at.slug}/branch/${path(branch)}` }
}

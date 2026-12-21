---
name: oasis-repository-onboarding
description: Guide an operator through onboarding an open-source GitHub repository into the OASIS organization and running an AppSecAI repository scan through the UX. Use when preparing or executing the OASIS repository onboarding and steward review workflow.
---

# OASIS Repository Onboarding

Use this skill to take a GitHub repository through OASIS fork preparation and AppSecAI's **Run New Scan** UX. The intended result is a completed AppSecAI analysis for steward review. Keep automatic pull request creation disabled.

The OASIS web application does not currently discover or load skills from this directory. This file is reusable guidance for an agent or contributor that has been directed to read it.

## Prerequisites

- GitHub CLI (`gh`) is installed and authenticated. The authenticated GitHub identity can read the source repository and create or reuse a repository in the `owasp-oasis` organization.
- The operator can access the AppSecAI UX and select the `owasp-oasis` account.
- The AppSecAI GitHub App is installed for the OASIS organization and has access to the target OASIS repository. If the installation is limited to selected repositories, an authorized GitHub organization administrator may need to add the fork in GitHub's Installed GitHub Apps settings.
- The operator has a source repository name (`OWNER/REPO`) or GitHub URL. A branch is optional and defaults to the source repository's default branch.
- The operator can choose suitable scanners and settings presented by the AppSecAI wizard. A locally installed scanner and pre-generated SARIF are not required for **Run New Scan**.

## Workflow

### 1. Resolve and inspect the source

Accept either a repository name or URL. Use `gh` to resolve the canonical owner/name, default branch, archive state, and license when available.

```bash
gh auth status
gh repo view "$SOURCE" --json nameWithOwner,defaultBranchRef,isArchived,licenseInfo,url
```

Stop if the source cannot be viewed, is archived, or its suitability is unclear. Do not infer permission to use a repository solely from public visibility.

### 2. Check GitHub and AppSecAI access

Check whether the expected OASIS fork already exists:

```bash
gh repo view "owasp-oasis/$REPO" --json nameWithOwner,isFork,parent,defaultBranchRef,url
```

If it exists, verify its parent is the intended source. If it does not exist, confirm the authenticated `gh` identity can create a fork in `owasp-oasis` before proceeding.

Before starting a scan, confirm the OASIS fork is visible in AppSecAI under the `owasp-oasis` account. Visibility in the repository list is the practical UX check used in the walkthrough. If it is absent, stop and have an authorized administrator update AppSecAI's GitHub App repository access in GitHub settings, then allow the repository to sync and check again. Do not submit a scan against a similarly named repository in another organization.

### 3. Create or reuse the OASIS fork

When the expected fork does not exist, create it:

```bash
gh repo fork "$SOURCE" --org owasp-oasis --clone=false
```

Verify the resulting fork and its default branch:

```bash
gh repo view "owasp-oasis/$REPO" --json nameWithOwner,isFork,parent,defaultBranchRef,url
```

If a repository with that name exists but is not a fork of the expected source, stop and report the conflict. Do not overwrite or delete it.

### 4. Configure the AppSecAI UX scan

In AppSecAI, select the `owasp-oasis` account and open **Run New Scan**. Choose the OASIS fork and the requested branch or its default branch. Under vulnerability source, choose **Run New Scan** so AppSecAI scans the repository without an uploaded results file.

Choose one or more SAST scanners offered by the wizard. Use its recommendation as a starting point, then select scanners suitable for the repository's languages. Configure any available scanner scope, exclusions, rules, or language settings. If a needed option is not exposed, record that as a limitation rather than claiming it was applied.

Record the commit shown by the wizard or scan details when available. Scanner selection and configuration may differ for each repository.

### 5. Configure and submit

Set a recognizable run name and the processing options needed for review. Explicitly turn **Auto Create PRs** off. Review the configuration, submit the scan, and record its run ID.

The Java encoder walkthrough and the `safetypes` walkthrough both covered the repository-driven scan setup with automatic PR creation disabled. The `safetypes` scan was observed as running after submission. Do not describe a scan as successful until its terminal state is visible.

### 6. Monitor and review

Keep the run ID and use the AppSecAI GUI to monitor the run. When processing finishes, inspect findings, triage, proposed fixes, and validation outcomes. Summarize the findings for the repository steward and record their decisions.

### 7. Publish steward-approved fixes

The intended workflow is for the steward to create PRs manually through the AppSecAI GUI for approved fixes. Confirm the available finding-level GUI action and resulting PR behavior during use. If the interface does not provide selective PR creation, record the observed limitation and do not enable automatic PR creation as a substitute without direction from the steward.

## Run record

```text
Source repository name or URL:
OASIS fork:
Branch and commit scanned:
GitHub access check:
AppSecAI account and repository visibility check:
Scanner(s) and versions shown:
Scanner settings or exclusions:
Run name and run ID:
Terminal scan status:
Findings and proposed fixes summary:
Steward decisions:
PRs created by steward:
Observed gaps or errors:
```

## Current limits

- This skill describes the AppSecAI UX workflow. It does not require CLI-generated reports or SARIF upload.
- The installed AppSecAI CLI inspected during the walkthrough was `v0.1.0-rc.1` and did not advertise the documented `--files` multi-report option. Do not rely on that CLI option for this UX process.
- No documented AppSecAI API operation was found for adding a repository to the GitHub App's selected-repository access. Manage that access in GitHub settings.
- The OASIS app itself does not currently load this skill automatically.

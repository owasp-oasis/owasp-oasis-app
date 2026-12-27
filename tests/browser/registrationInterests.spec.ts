import { expect, test } from '@playwright/test'

test('saves signup preferences and displays them for administrators', async ({ page }, testInfo) => {
  const email = 'signup-' + testInfo.project.name + '@oasis-test.internal'
  await page.goto('/')
  await page.locator('#name-validator').fill('Test Signup')
  await page.locator('#email-validator').fill(email)
  await page.getByRole('checkbox', { name: /Repo Security Steward/ }).check()
  const form = page.locator('#register-form')
  await form.getByText('More ways to contribute').click()
  await form.getByRole('checkbox', { name: /^Developer/ }).check()
  await form.getByRole('checkbox', { name: /^Other/ }).check()
  await form.getByPlaceholder('What would you like to help with?').fill('Review documentation')
  const submitted = page.waitForResponse(response => response.url().endsWith('/api/register') && response.request().method() === 'POST')
  await form.getByRole('button', { name: 'Join Team OASIS' }).click()
  const response = await submitted
  expect(response.status()).toBe(200)
  expect(response.request().postDataJSON()).toMatchObject({
    role: 'validator',
    contribution_interests: ['steward', 'developer', 'other'],
    other_interest: 'Review documentation',
  })
  await expect(form.getByText("You're in.", { exact: false })).toBeVisible()
  await page.goto('/__demo/persona?as=demo-admin')
  const adminResponse = await page.request.get('/api/admin/users?q=' + encodeURIComponent(email))
  expect(adminResponse.status()).toBe(200)
  const data = await adminResponse.json()
  expect(data.users).toHaveLength(1)
  expect(data.users[0].registration_role).toBe('validator')
  expect(JSON.parse(data.users[0].contribution_interests_json)).toEqual({
    interests: ['steward', 'developer', 'other'], other: 'Review documentation',
  })
  await page.goto('/admin')
  const row = page.getByRole('row').filter({ hasText: email })
  await expect(row.getByText('Repo Security Steward/Owner, Developer, Other: Review documentation')).toBeVisible()
})

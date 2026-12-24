# Admin User Routes

Admin-only endpoints for the `/dashboard/admin/users` screen.

Sources:
- `app/api/admin/users/route.ts`
- `app/api/admin/users/[id]/route.ts`
- `app/api/admin/users/[id]/characters/[charId]/route.ts`
- `lib/services/admin/users.service.ts`

All routes require an authenticated session with `session.user.role === "admin"`.

---

## GET /api/admin/users

Returns paginated users with their cached characters.

### Query Parameters

| Parameter | Type | Default | Notes |
|---|---|---|---|
| `page` | number | `1` | Values below 1 become 1. Invalid numbers become 1. |
| `pageSize` | number | `25` | Clamped to 1-100. Invalid numbers become 25. |
| `search` | string | none | Case-insensitive partial match on email, username, or name. |
| `role` | string | none | Exact match on `user.role`. |

### 200 OK

```json
{
  "data": [
    {
      "id": "user_123",
      "name": "Admin",
      "email": "admin@example.com",
      "username": "admin",
      "role": "admin",
      "createdAt": "2026-08-14T10:30:00.000Z",
      "characters": [
        {
          "id": 42,
          "hashedId": "char_hash",
          "name": "Main",
          "class": "WARRIOR"
        }
      ]
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 25
}
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 403 | `{ "error": "Forbidden" }` | Missing session or non-admin user. |

---

## PATCH /api/admin/users/[id]

Updates a user's email and/or password.

`id` is `user.id`.

### Request Body

```json
{
  "email": "new@example.com",
  "newPassword": "new-password"
}
```

Both fields are optional, but an empty body is effectively a no-op and still returns `{ "ok": true }`.
`email` must be a string when present. `newPassword` must be a string with at least 8 characters when present.

### 200 OK

```json
{ "ok": true }
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 400 | `{ "error": "<message>" }` | Email update or Better Auth password update failed. |
| 400 | `{ "error": "Invalid JSON body" }` | Request body could not be parsed as JSON. |
| 400 | `{ "error": "JSON body must be an object" }` | Request JSON was not an object. |
| 400 | `{ "error": "email must be a string" }` | `email` was present but not a string. |
| 400 | `{ "error": "newPassword must be at least 8 characters" }` | `newPassword` was present but too short. |
| 403 | `{ "error": "Forbidden" }` | Missing session or non-admin user. |

### Side Effects

- `email` updates `user.email` and `user.updated_at`.
- `newPassword` is applied through `auth.api.setUserPassword`.

---

## DELETE /api/admin/users/[id]

Deletes a user.

`id` is `user.id`.

### 204 No Content

Empty response body.

### Errors

| Status | Body | Cause |
|---|---|---|
| 403 | `{ "error": "Forbidden" }` | Missing session or non-admin user. |

### Side Effects

`deleteUser` in `lib/services/auth-users.service.ts` explicitly batches removal of sessions, accounts, tracked prices, gear presets, pets, characters and preferences before deleting the user. Character cleanup does not rely on a foreign key.

---

## DELETE /api/admin/users/[id]/characters/[charId]

Dissociates a cached character from a user.

`id` is `user.id`. `charId` is the numeric `characters.id` primary key.

### 204 No Content

Empty response body.

### Errors

| Status | Body | Cause |
|---|---|---|
| 403 | `{ "error": "Forbidden" }` | Missing session or non-admin user. |

### Side Effects

Deletes the matching row from `characters` where both `characters.id` and `characters.user_id` match the path parameters.


// Définitions de tables uniquement. Pas d'`import "server-only"` ici :
// drizzle-kit charge ce fichier hors de Next.js pour générer les migrations.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const ROLES = ["ADMIN", "TRAINER", "MEMBER"] as const;
export type Role = (typeof ROLES)[number];

export const userRole = pgEnum("user_role", ROLES);
export const membershipStatus = pgEnum("membership_status", ["PENDING", "ACTIVE", "EXPIRED", "CANCELLED"]);
export const bookingStatus = pgEnum("booking_status", ["CONFIRMED", "CANCELLED"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    fullName: text("full_name").notNull(),
    phone: text("phone"),
    passwordHash: text("password_hash").notNull(),
    role: userRole("role").notNull().default("MEMBER"),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`),
    index("users_full_name_trgm_idx").using("gin", t.fullName.op("gin_trgm_ops")),
    index("users_email_trgm_idx").using("gin", t.email.op("gin_trgm_ops")),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict", onUpdate: "restrict" }),
    plan: text("plan").notNull(),
    status: membershipStatus("status").notNull().default("PENDING"),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    ...timestamps,
  },
  (t) => [
    index("memberships_user_status_idx").on(t.userId, t.status),
    uniqueIndex("memberships_one_active_per_user_uq")
      .on(t.userId)
      .where(sql`status = 'ACTIVE'`),
    check("memberships_dates_chk", sql`${t.endsOn} >= ${t.startsOn}`),
  ],
);

export const gymClasses = pgTable(
  "gym_classes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    trainerId: uuid("trainer_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict", onUpdate: "restrict" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    capacity: integer("capacity").notNull(),
    ...timestamps,
  },
  (t) => [
    index("gym_classes_trainer_starts_idx").on(t.trainerId, t.startsAt),
    check("gym_classes_time_chk", sql`${t.endsAt} > ${t.startsAt}`),
    check("gym_classes_capacity_chk", sql`${t.capacity} > 0`),
  ],
);

export const bookings = pgTable(
  "bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict", onUpdate: "restrict" }),
    classId: uuid("class_id")
      .notNull()
      .references(() => gymClasses.id, { onDelete: "restrict", onUpdate: "restrict" }),
    status: bookingStatus("status").notNull().default("CONFIRMED"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("bookings_class_status_idx").on(t.classId, t.status),
    uniqueIndex("bookings_user_class_active_uq")
      .on(t.userId, t.classId)
      .where(sql`status <> 'CANCELLED'`),
    check("bookings_cancelled_at_chk", sql`(${t.status} = 'CANCELLED') = (${t.cancelledAt} IS NOT NULL)`),
  ],
);

/**
 * Clés d'idempotence des requêtes mutantes (réservation). Une clé appartient à un utilisateur ;
 * la réponse enregistrée est rejouée à l'identique tant que la clé n'a pas expiré.
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade", onUpdate: "restrict" }),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    responseStatus: smallint("response_status"),
    responseBody: jsonb("response_body"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: "idempotency_keys_pk", columns: [t.userId, t.key] }),
    index("idempotency_keys_expires_idx").on(t.expiresAt),
    check(
      "idempotency_keys_response_chk",
      sql`(${t.responseStatus} IS NULL) = (${t.responseBody} IS NULL)`,
    ),
  ],
);

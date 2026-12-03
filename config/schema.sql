-- Library Seat Management System - MySQL 5.7+ / 8.x schema (idempotent)

CREATE TABLE IF NOT EXISTS users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(100) NOT NULL,
  email         VARCHAR(150) NOT NULL,
  phone         VARCHAR(20)  NULL,
  student_id    VARCHAR(50)  NULL,
  password_hash VARCHAR(255) NOT NULL,
  role          ENUM('student','staff','admin') NOT NULL DEFAULT 'student',
  status        ENUM('pending','active','suspended') NOT NULL DEFAULT 'active',
  created_at    DATETIME NOT NULL,
  updated_at    DATETIME NOT NULL,
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_phone (phone),
  KEY idx_users_role (role),
  KEY idx_users_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS zones (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(80)  NOT NULL,
  description VARCHAR(255) NULL,
  is_quiet    TINYINT(1)   NOT NULL DEFAULT 0,
  created_at  DATETIME     NOT NULL,
  UNIQUE KEY uq_zones_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seats (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  zone_id       INT         NOT NULL,
  label         VARCHAR(20) NOT NULL,
  row_no        INT         NOT NULL DEFAULT 0,
  col_no        INT         NOT NULL DEFAULT 0,
  has_socket    TINYINT(1)  NOT NULL DEFAULT 0,
  near_window   TINYINT(1)  NOT NULL DEFAULT 0,
  is_quiet      TINYINT(1)  NOT NULL DEFAULT 0,
  status        ENUM('active','blocked','reserved') NOT NULL DEFAULT 'active',
  status_reason VARCHAR(255) NULL,
  created_at    DATETIME    NOT NULL,
  UNIQUE KEY uq_zone_label (zone_id, label),
  KEY idx_seats_status (status),
  CONSTRAINT fk_seats_zone FOREIGN KEY (zone_id) REFERENCES zones (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- active_key is NULL for finished bookings, so the unique index only constrains live bookings.
-- It is the second layer of double-booking protection (the first is the row lock in bookingService).
CREATE TABLE IF NOT EXISTS bookings (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  code           VARCHAR(12) NOT NULL,
  user_id        INT         NOT NULL,
  seat_id        INT         NOT NULL,
  start_time     DATETIME    NOT NULL,
  end_time       DATETIME    NOT NULL,
  status         ENUM('booked','checked_in','completed','cancelled','no_show') NOT NULL DEFAULT 'booked',
  checked_in_at  DATETIME    NULL,
  checked_out_at DATETIME    NULL,
  reminder_sent  TINYINT(1)  NOT NULL DEFAULT 0,
  release_warned TINYINT(1)  NOT NULL DEFAULT 0,
  created_by     INT         NULL,
  created_at     DATETIME    NOT NULL,
  updated_at     DATETIME    NOT NULL,
  active_key     TINYINT GENERATED ALWAYS AS (IF(status IN ('booked','checked_in'), 1, NULL)) STORED,
  UNIQUE KEY uq_booking_code (code),
  UNIQUE KEY uq_seat_active (seat_id, start_time, active_key),
  KEY idx_bookings_seat_time (seat_id, start_time, end_time),
  KEY idx_bookings_user_time (user_id, start_time),
  KEY idx_bookings_status_start (status, start_time),
  CONSTRAINT chk_booking_time CHECK (end_time > start_time),
  CONSTRAINT fk_bookings_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_bookings_seat FOREIGN KEY (seat_id) REFERENCES seats (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS waitlist (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  user_id     INT      NOT NULL,
  zone_id     INT      NULL,
  start_time  DATETIME NOT NULL,
  end_time    DATETIME NOT NULL,
  status      ENUM('waiting','notified','fulfilled','cancelled') NOT NULL DEFAULT 'waiting',
  created_at  DATETIME NOT NULL,
  notified_at DATETIME NULL,
  KEY idx_waitlist_lookup (status, start_time, end_time),
  CONSTRAINT fk_waitlist_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_waitlist_zone FOREIGN KEY (zone_id) REFERENCES zones (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notifications (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT          NOT NULL,
  type       ENUM('info','success','warning','danger') NOT NULL DEFAULT 'info',
  title      VARCHAR(120) NOT NULL,
  message    VARCHAR(500) NOT NULL,
  link       VARCHAR(255) NULL,
  is_read    TINYINT(1)   NOT NULL DEFAULT 0,
  created_at DATETIME     NOT NULL,
  KEY idx_notifications_user (user_id, is_read, id),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS penalties (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT          NOT NULL,
  type       ENUM('strike','ban') NOT NULL,
  reason     VARCHAR(255) NOT NULL,
  booking_id INT          NULL,
  is_active  TINYINT(1)   NOT NULL DEFAULT 1,
  expires_at DATETIME     NULL,
  created_at DATETIME     NOT NULL,
  KEY idx_penalties_user (user_id, type, is_active),
  CONSTRAINT fk_penalties_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS settings (
  key_name VARCHAR(60) NOT NULL PRIMARY KEY,
  `value`  TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT          NULL,
  action     VARCHAR(60)  NOT NULL,
  entity     VARCHAR(40)  NOT NULL,
  entity_id  INT          NULL,
  details    VARCHAR(500) NULL,
  ip         VARCHAR(64)  NULL,
  created_at DATETIME     NOT NULL,
  KEY idx_audit_created (created_at),
  KEY idx_audit_entity (entity, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

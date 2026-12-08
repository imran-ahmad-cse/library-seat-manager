-- Module tables (attendance, fees, complaints, notices, doubts, chat, extras). Idempotent.

CREATE TABLE IF NOT EXISTS attendance (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  att_date DATE NOT NULL,
  status ENUM('present','late','absent','leave') NOT NULL,
  in_time DATETIME NULL,
  out_time DATETIME NULL,
  minutes INT NOT NULL DEFAULT 0,
  source ENUM('auto','manual') NOT NULL DEFAULT 'auto',
  booking_id INT NULL,
  note VARCHAR(255) NULL,
  updated_by INT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  UNIQUE KEY uq_att_user_date (user_id, att_date),
  KEY idx_att_date (att_date, status),
  CONSTRAINT fk_att_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS leave_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  reason VARCHAR(500) NOT NULL,
  attachment VARCHAR(255) NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  reviewed_by INT NULL,
  review_note VARCHAR(255) NULL,
  created_at DATETIME NOT NULL,
  KEY idx_leave_status (status),
  CONSTRAINT fk_leave_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fee_plans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  cycle ENUM('monthly','quarterly','half_yearly','yearly','one_time') NOT NULL DEFAULT 'monthly',
  shift_label VARCHAR(40) NULL,
  registration_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
  deposit DECIMAL(10,2) NOT NULL DEFAULT 0,
  late_fee_type ENUM('flat','per_day') NOT NULL DEFAULT 'flat',
  late_fee_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  late_grace_days INT NOT NULL DEFAULT 3,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_plan_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS student_fee_plans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  plan_id INT NOT NULL,
  start_date DATE NOT NULL,
  next_due_date DATE NOT NULL,
  cycles INT NOT NULL DEFAULT 1,
  first_billed TINYINT(1) NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  KEY idx_sfp_due (is_active, next_due_date),
  CONSTRAINT fk_sfp_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_sfp_plan FOREIGN KEY (plan_id) REFERENCES fee_plans (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fee_discounts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  kind ENUM('plan','student','advance','early','coupon','seasonal') NOT NULL,
  dtype ENUM('percent','flat') NOT NULL,
  value DECIMAL(10,2) NOT NULL,
  max_cap DECIMAL(10,2) NULL,
  valid_from DATE NULL,
  valid_to DATE NULL,
  plan_id INT NULL,
  min_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  min_cycles INT NOT NULL DEFAULT 1,
  early_days INT NOT NULL DEFAULT 0,
  code VARCHAR(30) NULL,
  is_public TINYINT(1) NOT NULL DEFAULT 0,
  usage_limit INT NULL,
  per_student_limit INT NOT NULL DEFAULT 1,
  used_count INT NOT NULL DEFAULT 0,
  status ENUM('active','paused','expired') NOT NULL DEFAULT 'active',
  approval ENUM('approved','pending','rejected') NOT NULL DEFAULT 'approved',
  created_by INT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_discount_code (code),
  KEY idx_discount_kind (kind, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS student_discounts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  discount_id INT NOT NULL,
  user_id INT NOT NULL,
  once TINYINT(1) NOT NULL DEFAULT 0,
  valid_from DATE NULL,
  valid_to DATE NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('pending','approved','revoked','used') NOT NULL DEFAULT 'approved',
  created_by INT NULL,
  approved_by INT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_sd_user (user_id, status),
  CONSTRAINT fk_sd_discount FOREIGN KEY (discount_id) REFERENCES fee_discounts (id),
  CONSTRAINT fk_sd_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fee_invoices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_no VARCHAR(30) NULL,
  user_id INT NOT NULL,
  plan_id INT NULL,
  sfp_id INT NULL,
  period_label VARCHAR(60) NOT NULL,
  cycles INT NOT NULL DEFAULT 1,
  due_date DATE NOT NULL,
  base_amount DECIMAL(10,2) NOT NULL,
  extra_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  discount_total DECIMAL(10,2) NOT NULL DEFAULT 0,
  late_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
  adjust_total DECIMAL(10,2) NOT NULL DEFAULT 0,
  net_amount DECIMAL(10,2) NOT NULL,
  paid_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  status ENUM('due','partial','paid','overdue','cancelled','waived') NOT NULL DEFAULT 'due',
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_invoice_no (invoice_no),
  UNIQUE KEY uq_invoice_sfp_due (sfp_id, due_date),
  KEY idx_invoice_user (user_id, status),
  KEY idx_invoice_due (status, due_date),
  CONSTRAINT fk_inv_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS invoice_discount_lines (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  discount_id INT NULL,
  name VARCHAR(100) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  dtype VARCHAR(10) NOT NULL,
  value DECIMAL(10,2) NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  reason VARCHAR(255) NULL,
  applied_by INT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  KEY idx_idl_invoice (invoice_id, is_active),
  CONSTRAINT fk_idl_invoice FOREIGN KEY (invoice_id) REFERENCES fee_invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fee_payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  user_id INT NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  expected_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  method ENUM('cash','upi','bank','cheque') NOT NULL,
  utr VARCHAR(30) NULL,
  screenshot VARCHAR(255) NULL,
  coupon_code VARCHAR(30) NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  receipt_no VARCHAR(30) NULL,
  reject_reason VARCHAR(255) NULL,
  reviewed_by INT NULL,
  reviewed_at DATETIME NULL,
  created_by INT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_payment_utr (utr),
  UNIQUE KEY uq_payment_receipt (receipt_no),
  KEY idx_payment_status (status, created_at),
  CONSTRAINT fk_pay_invoice FOREIGN KEY (invoice_id) REFERENCES fee_invoices (id),
  CONSTRAINT fk_pay_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fee_coupon_uses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  discount_id INT NOT NULL,
  user_id INT NOT NULL,
  invoice_id INT NOT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_cu (discount_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fee_adjustments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  type ENUM('waiver','refund','adjustment') NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  created_by INT NULL,
  created_at DATETIME NOT NULL,
  CONSTRAINT fk_adj_invoice FOREIGN KEY (invoice_id) REFERENCES fee_invoices (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS complaints (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  category VARCHAR(30) NOT NULL,
  priority ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  title VARCHAR(150) NOT NULL,
  description TEXT NOT NULL,
  seat_id INT NULL,
  zone_id INT NULL,
  photo VARCHAR(255) NULL,
  anonymous TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('open','assigned','in_progress','resolved','closed','reopened') NOT NULL DEFAULT 'open',
  assigned_to INT NULL,
  sla_due DATETIME NOT NULL,
  escalated TINYINT(1) NOT NULL DEFAULT 0,
  resolved_at DATETIME NULL,
  rating TINYINT NULL,
  rating_comment VARCHAR(255) NULL,
  is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  KEY idx_complaint_status (status, priority),
  KEY idx_complaint_user (user_id),
  CONSTRAINT fk_complaint_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS complaint_comments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  complaint_id INT NOT NULL,
  user_id INT NOT NULL,
  body VARCHAR(1000) NOT NULL,
  kind ENUM('reply','internal','status') NOT NULL DEFAULT 'reply',
  created_at DATETIME NOT NULL,
  KEY idx_cc_complaint (complaint_id),
  CONSTRAINT fk_cc_complaint FOREIGN KEY (complaint_id) REFERENCES complaints (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS complaint_votes (
  complaint_id INT NOT NULL,
  user_id INT NOT NULL,
  PRIMARY KEY (complaint_id, user_id),
  CONSTRAINT fk_cv_complaint FOREIGN KEY (complaint_id) REFERENCES complaints (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(150) NOT NULL,
  body TEXT NOT NULL,
  ntype ENUM('general','important','urgent','holiday','exam','event','fee') NOT NULL DEFAULT 'general',
  attachment VARCHAR(255) NULL,
  pinned TINYINT(1) NOT NULL DEFAULT 0,
  publish_at DATETIME NOT NULL,
  expires_at DATETIME NULL,
  audience ENUM('all','role','zone','overdue','selected') NOT NULL DEFAULT 'all',
  audience_value VARCHAR(40) NULL,
  ack_required TINYINT(1) NOT NULL DEFAULT 0,
  is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  notified TINYINT(1) NOT NULL DEFAULT 0,
  created_by INT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_notice_pub (is_deleted, publish_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notice_targets (
  notice_id INT NOT NULL,
  user_id INT NOT NULL,
  PRIMARY KEY (notice_id, user_id),
  CONSTRAINT fk_nt_notice FOREIGN KEY (notice_id) REFERENCES notices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notice_reads (
  notice_id INT NOT NULL,
  user_id INT NOT NULL,
  read_at DATETIME NOT NULL,
  acked_at DATETIME NULL,
  PRIMARY KEY (notice_id, user_id),
  CONSTRAINT fk_nr_notice FOREIGN KEY (notice_id) REFERENCES notices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS holidays (
  id INT AUTO_INCREMENT PRIMARY KEY,
  hdate DATE NOT NULL,
  title VARCHAR(120) NOT NULL,
  htype ENUM('closed','special') NOT NULL DEFAULT 'closed',
  open_time VARCHAR(5) NULL,
  close_time VARCHAR(5) NULL,
  created_by INT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_holiday_date (hdate)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS doubts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  title VARCHAR(150) NOT NULL,
  body TEXT NOT NULL,
  subject VARCHAR(40) NOT NULL,
  image VARCHAR(255) NULL,
  accepted_answer_id INT NULL,
  hidden TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  KEY idx_doubt_subject (subject, hidden),
  CONSTRAINT fk_doubt_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS doubt_answers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  doubt_id INT NOT NULL,
  user_id INT NOT NULL,
  body TEXT NOT NULL,
  verified_by INT NULL,
  hidden TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  KEY idx_da_doubt (doubt_id),
  CONSTRAINT fk_da_doubt FOREIGN KEY (doubt_id) REFERENCES doubts (id) ON DELETE CASCADE,
  CONSTRAINT fk_da_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS doubt_votes (
  answer_id INT NOT NULL,
  user_id INT NOT NULL,
  PRIMARY KEY (answer_id, user_id),
  CONSTRAINT fk_dv_answer FOREIGN KEY (answer_id) REFERENCES doubt_answers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_rooms (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('room','dm') NOT NULL DEFAULT 'room',
  name VARCHAR(80) NOT NULL,
  description VARCHAR(200) NULL,
  dm_key VARCHAR(30) NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_room_dm (dm_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_members (
  room_id INT NOT NULL,
  user_id INT NOT NULL,
  last_read_id INT NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, user_id),
  CONSTRAINT fk_cm_room FOREIGN KEY (room_id) REFERENCES chat_rooms (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  user_id INT NOT NULL,
  body VARCHAR(1000) NOT NULL,
  image VARCHAR(255) NULL,
  reply_to INT NULL,
  deleted TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  KEY idx_cmsg_room (room_id, id),
  CONSTRAINT fk_cmsg_room FOREIGN KEY (room_id) REFERENCES chat_rooms (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_reports (
  id INT AUTO_INCREMENT PRIMARY KEY,
  message_id INT NOT NULL,
  reporter_id INT NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('open','resolved') NOT NULL DEFAULT 'open',
  handled_by INT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_creport_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_bans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  until_at DATETIME NOT NULL,
  reason VARCHAR(255) NOT NULL,
  created_by INT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_cban_user (user_id, until_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_blocks (
  user_id INT NOT NULL,
  blocked_id INT NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS feedback (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  ftype ENUM('suggestion','praise','other') NOT NULL DEFAULT 'suggestion',
  message VARCHAR(1000) NOT NULL,
  created_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS faq (
  id INT AUTO_INCREMENT PRIMARY KEY,
  question VARCHAR(250) NOT NULL,
  answer TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS lost_found (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  kind ENUM('lost','found') NOT NULL,
  title VARCHAR(120) NOT NULL,
  description VARCHAR(500) NULL,
  status ENUM('open','returned') NOT NULL DEFAULT 'open',
  created_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS seat_change_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  booking_id INT NOT NULL,
  to_seat_id INT NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  reviewed_by INT NULL,
  review_note VARCHAR(255) NULL,
  created_at DATETIME NOT NULL,
  KEY idx_scr_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS visitors (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  phone VARCHAR(20) NULL,
  purpose VARCHAR(150) NOT NULL,
  whom VARCHAR(100) NULL,
  in_time DATETIME NOT NULL,
  out_time DATETIME NULL,
  created_by INT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

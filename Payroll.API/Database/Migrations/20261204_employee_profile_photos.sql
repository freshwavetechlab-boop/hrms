CREATE TABLE IF NOT EXISTS employee_profile_photos (
    EmployeeId INT PRIMARY KEY,
    ContentType VARCHAR(32) NOT NULL,
    ImageBytes MEDIUMBLOB NOT NULL,
    CreatedAt DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    CONSTRAINT FK_employee_profile_photo_employee FOREIGN KEY (EmployeeId) REFERENCES employees(Id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- AccessControlPolicies as created by Mattermost migration 000134 (columns only).
CREATE TABLE AccessControlPolicies (
    ID varchar(26) PRIMARY KEY,
    Name varchar(128) NOT NULL,
    Type varchar(128) NOT NULL,
    Active bool NOT NULL,
    CreateAt bigint NOT NULL,
    Revision int NOT NULL,
    Version varchar(8) NOT NULL,
    Data jsonb,
    Props jsonb
);

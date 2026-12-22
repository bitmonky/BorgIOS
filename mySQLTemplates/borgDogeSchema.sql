-- BorgDoge local ledger schema.
-- Every dogeNode keeps a replica of ledger transactions it is randomly
-- selected to store, plus the latest account snapshots those records apply to.

CREATE DATABASE IF NOT EXISTS `borgDoge`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
USE `borgDoge`;

CREATE TABLE IF NOT EXISTS `tblDogeAccount` (
  `dgaMUID` varchar(64) NOT NULL,
  `dgaDogeNID` varchar(64) NOT NULL,
  `dgaDogeAddress` varchar(64) NOT NULL,
  `dgaNodeIp` varchar(64) NOT NULL DEFAULT '',
  `dgaOpenTx` varchar(64) NOT NULL,
  `dgaLastTx` varchar(64) NOT NULL,
  `dgaSeq` bigint(20) unsigned NOT NULL DEFAULT 1,
  `dgaAvailable` decimal(29,8) NOT NULL DEFAULT 0.00000000,
  `dgaReserved` decimal(29,8) NOT NULL DEFAULT 0.00000000,
  `dgaStatus` varchar(16) NOT NULL DEFAULT 'active',
  `dgaCreatedAt` bigint(20) NOT NULL,
  `dgaUpdatedAt` bigint(20) NOT NULL,
  PRIMARY KEY (`dgaMUID`),
  UNIQUE KEY `uniq_dgaDogeAddress` (`dgaDogeAddress`),
  KEY `idx_dgaDogeNID` (`dgaDogeNID`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tblDogeLedgerTx` (
  `dltTxId` varchar(64) NOT NULL,
  `dltType` varchar(24) NOT NULL,
  `dltMUID` varchar(64) NOT NULL,
  `dltDogeNID` varchar(64) NOT NULL,
  `dltDogeAddress` varchar(64) NOT NULL,
  `dltNodeIp` varchar(64) DEFAULT NULL,
  `dltAmount` decimal(29,8) NOT NULL DEFAULT 0.00000000,
  `dltFee` decimal(29,8) NOT NULL DEFAULT 0.00000000,
  `dltRef` varchar(160) NOT NULL,
  `dltSeq` bigint(20) unsigned NOT NULL,
  `dltPrevTx` varchar(64) DEFAULT NULL,
  `dltAvailableAfter` decimal(29,8) NOT NULL DEFAULT 0.00000000,
  `dltReservedAfter` decimal(29,8) NOT NULL DEFAULT 0.00000000,
  `dltStatus` varchar(16) NOT NULL DEFAULT 'confirmed',
  `dltOriginSig` text,
  `dltCreatedAt` bigint(20) NOT NULL,
  PRIMARY KEY (`dltTxId`),
  UNIQUE KEY `uniq_dltType_dltRef` (`dltType`,`dltRef`),
  KEY `idx_dltMUID_dltSeq` (`dltMUID`,`dltSeq`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Deposit credits are indexed by their chain outpoint.  A deposit is credited
-- only after the home dogeNID has reached the configured confirmation depth.
CREATE TABLE IF NOT EXISTS `tblDogeDeposit` (
  `tddTxid` varchar(64) NOT NULL,
  `tddVout` int(10) unsigned NOT NULL,
  `tddMUID` varchar(64) NOT NULL,
  `tddDogeNID` varchar(64) NOT NULL,
  `tddDogeAddress` varchar(64) NOT NULL,
  `tddAmount` decimal(29,8) NOT NULL,
  `tddBlockHash` varchar(64) DEFAULT NULL,
  `tddBlockHeight` bigint(20) DEFAULT NULL,
  `tddConfirmations` int(11) NOT NULL DEFAULT 0,
  `tddStatus` varchar(16) NOT NULL DEFAULT 'seen',
  `tddCreditTx` varchar(64) DEFAULT NULL,
  `tddCreatedAt` bigint(20) NOT NULL,
  `tddUpdatedAt` bigint(20) NOT NULL,
  PRIMARY KEY (`tddTxid`,`tddVout`),
  KEY `idx_tddMUID` (`tddMUID`),
  KEY `idx_tddDogeAddress` (`tddDogeAddress`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `tblDogeWithdrawal` (
  `tdwRequestId` varchar(64) NOT NULL,
  `tdwMUID` varchar(64) NOT NULL,
  `tdwDogeNID` varchar(64) NOT NULL,
  `tdwDogeAddress` varchar(64) NOT NULL,
  `tdwToAddress` varchar(64) NOT NULL,
  `tdwAmount` decimal(29,8) NOT NULL,
  `tdwFee` decimal(29,8) NOT NULL DEFAULT 0.00000000,
  `tdwSignedRequest` longtext NOT NULL,
  `tdwReserveTx` varchar(64) DEFAULT NULL,
  `tdwSpendTxid` varchar(64) DEFAULT NULL,
  `tdwStatus` varchar(16) NOT NULL DEFAULT 'requested',
  `tdwCreatedAt` bigint(20) NOT NULL,
  `tdwUpdatedAt` bigint(20) NOT NULL,
  PRIMARY KEY (`tdwRequestId`),
  UNIQUE KEY `uniq_tdwSpendTxid` (`tdwSpendTxid`),
  KEY `idx_tdwMUID` (`tdwMUID`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `tblWhiteList` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `nodeIP` varchar(84) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_nodeIP` (`nodeIP`)
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
  
CREATE TABLE `tblFarmer` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `farmerMUID` VARCHAR(84) NOT NULL,
  UNIQUE KEY `unique_farmerMUID` (`farmerMUID`)
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `borg_replay_log` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `replayKey` varchar(200) NOT NULL,
  `tokTime` bigint(20) NOT NULL,
  `borgHUID` varchar(100) NOT NULL,
  `peerMUID` varchar(100) DEFAULT NULL,
  `cownHUID` varchar(100) DEFAULT NULL,
  `cownFee` decimal(29,9) DEFAULT NULL,
  `service` varchar(100) DEFAULT NULL,
  `request` varchar(100) DEFAULT NULL,
  `borgToken` text NOT NULL,
  `borgTokenSig` varchar(200) NOT NULL,
  `signedPayload` text NOT NULL,
  `createdAt` timestamp NULL DEFAULT current_timestamp(),
  `bytesIn` bigint(20) DEFAULT NULL,
  `bytesOut` bigint(20) DEFAULT NULL,
  `msgHash` char(64) DEFAULT NULL,
  `logTime` bigint(20) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_replay` (`replayKey`),
  KEY `idx_borgHUID_tokTime` (`borgHUID`,`tokTime` DESC),
  KEY `idx_tokTime` (`tokTime` DESC),
  KEY `idx_node_time` (`peerMUID`,`tokTime` DESC),
  KEY `idx_cownHUID` (`cownHUID`)
) ENGINE=InnoDB AUTO_INCREMENT=36423 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

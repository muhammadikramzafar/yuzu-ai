<?php

declare(strict_types=1);

namespace Yuzu\Store;

/** A database error from WpdbDriver (PdoDriver throws PDOException). The code is the MySQL error number, or 0. */
final class DatabaseException extends \RuntimeException
{
}

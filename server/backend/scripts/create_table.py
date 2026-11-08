"""Create the DynamoDB table (local by default). Safe to run more than once."""

from app.store import create_table_if_missing, table

if __name__ == "__main__":
    created = create_table_if_missing()
    print(f"table {table()}: {'created' if created else 'already exists'}")

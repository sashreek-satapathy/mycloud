import argparse
from sqlalchemy.orm import Session
from .db import Base, engine, SessionLocal
from .models import User
from .security import hash_password, random_account_id, secret_key

def main():
    secret_key()
    Base.metadata.create_all(bind=engine)
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    create = sub.add_parser("create-admin")
    create.add_argument("--account-id", default="")
    create.add_argument("--password", required=True)
    quota = sub.add_parser("set-quota", help="Change an existing account's storage quota")
    quota.add_argument("--account-id", required=True)
    quota.add_argument("--gib", type=float, required=True, help="New quota in GiB (1-500)")
    args = parser.parse_args()
    db: Session = SessionLocal()
    try:
        if args.command == "create-admin":
            if len(args.password) < 12:
                raise SystemExit("Use an admin password of at least 12 characters.")
            account_id = args.account_id or random_account_id()
            if db.query(User).filter_by(account_id=account_id).first():
                raise SystemExit("That account ID already exists.")
            user = User(account_id=account_id, password_hash=hash_password(args.password),
                        role="admin", quota_bytes=500 * 1024**3)
            db.add(user)
            db.commit()
            print(f"Administrator created. Account ID: {account_id}")
        elif args.command == "set-quota":
            if not 1 <= args.gib <= 500:
                raise SystemExit("Quota must be between 1 and 500 GiB.")
            user = db.query(User).filter_by(account_id=args.account_id.strip().upper()).first()
            if not user:
                raise SystemExit("No account with that ID.")
            user.quota_bytes = int(args.gib * 1024**3)
            db.commit()
            print(f"{user.account_id} quota is now {args.gib:g} GiB.")
    finally:
        db.close()

if __name__ == "__main__":
    main()

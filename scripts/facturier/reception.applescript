use framework "Foundation"
use scripting additions
on run argv
set acct to item 1 of argv
set addr to item 2 of argv
set mid to item 3 of argv as integer
set dest to item 4 of argv
set vals to {}
tell application "Mail"
with timeout of 120 seconds
set a to account acct
if (email addresses of a) does not contain addr then error "Compte différent"
set box to mailbox "INBOX" of a
if mid is 0 then
set vals to get id of every message of box
else
set m to first message of box whose id is mid
set idx to 0
repeat with f in mail attachments of m
set idx to idx + 1
set nm to name of f
if nm ends with ".pdf" or nm ends with ".xml" then
if file size of f > 31457280 then
set end of vals to {idx,nm,false}
else
save f in POSIX file (dest & "/" & (idx as text))
set end of vals to {idx,nm,true}
end if
end if
end repeat
end if
end timeout
end tell
set j to current application's NSJSONSerialization's dataWithJSONObject:vals options:0 |error|:(missing value)
return (current application's NSString's alloc()'s initWithData:j encoding:4) as text
end run

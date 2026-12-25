use framework "Foundation"
use scripting additions
on run argv
set mailboxAddress to item 1 of argv
set firstPos to (item 2 of argv) as integer
set lastPos to (item 3 of argv) as integer
tell application "Mail"
with timeout of 220 seconds
set matchingAccounts to every account whose email addresses contains mailboxAddress
if (count of matchingAccounts) is not 1 then error "Compte introuvable ou ambigu"
tell mailbox "INBOX" of (item 1 of matchingAccounts)
if firstPos is 0 then
set mids to get id of every message
set vals to get subject of every message
if mids is not (get id of every message) then error "Boîte actualisée, recommencer"
else
set mids to get id of messages firstPos thru lastPos
set vals to get name of mail attachments of messages firstPos thru lastPos
if mids is not (get id of messages firstPos thru lastPos) then error "Boîte actualisée, recommencer"
end if
end tell
end timeout
end tell
set jsonData to current application's NSJSONSerialization's dataWithJSONObject:{mids,vals} options:0 |error|:(missing value)
return (current application's NSString's alloc()'s initWithData:jsonData encoding:4) as text
end run
